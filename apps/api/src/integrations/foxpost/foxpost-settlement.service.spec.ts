import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { UnasApiClient } from "../../imports/unas/unas-api.client.js";
import type { UnasAuthService } from "../../imports/unas/unas-auth.service.js";
import {
  FoxpostForeignMessageError,
  type FoxpostGmailClient,
} from "./foxpost-gmail.client.js";
import type {
  FoxpostMonthlyReportXlsx,
  FoxpostReportSettlement,
} from "./foxpost-monthly-report.xlsx.js";
import type { FoxpostSettlementParser } from "./foxpost-settlement.parser.js";
import type {
  FoxpostResolvedLineInput,
  FoxpostSettlementRepository,
} from "./foxpost-settlement.repository.js";
import { FoxpostSettlementService } from "./foxpost-settlement.service.js";

describe("FoxpostSettlementService", () => {
  /** The shop goes on calling a cancelled invoice billed (b1f3377f): its number must not settle the line. */
  for (const cancelled of [false, true])
    it(`uses local invoices first, falls back to read-only UNAS lookup, and rebuilds the monthly report${cancelled ? "; not to an invoice cancelled at Számlázz.hu" : ""}`, async () => {
      let savedLines: readonly FoxpostResolvedLineInput[] = [];
      let savedReport = false;
      let unasCalls = 0;
      const xlsx = {
        partnerCode: "W0166840",
        settlementCode: "26H31",
        periodStart: new Date("2026-07-27T00:00:00.000Z"),
        periodEnd: new Date("2026-08-02T00:00:00.000Z"),
        collectedAmount: 30_000,
        invoiceGrossAmount: 3_000,
        transferredAmount: 27_000,
        currency: "HUF",
        lines: [
          {
            sourceRowNumber: 11,
            referenceCode: "LOCAL-1",
            transactionDate: new Date("2026-07-31T00:00:00.000Z"),
            recipientName: "Helyi Vevő",
            parcelBarcode: "FOX-1",
            collectedAmount: 10_000,
          },
          {
            sourceRowNumber: 12,
            referenceCode: "REMOTE-2",
            transactionDate: new Date("2026-08-01T00:00:00.000Z"),
            recipientName: "Távoli Vevő",
            parcelBarcode: "FOX-2",
            collectedAmount: 20_000,
          },
        ],
      };
      const pdf = {
        partnerCode: "W0166840",
        settlementCode: "26H31",
        periodStart: new Date("2026-07-27T00:00:00.000Z"),
        periodEnd: new Date("2026-08-02T00:00:00.000Z"),
        invoiceNumber: "FX01015386",
        invoiceIssueDate: new Date("2026-08-06T00:00:00.000Z"),
        invoiceGrossAmount: 3_000,
        currency: "HUF",
      };
      const repository = {
        outboundInvoicesByNumber: async () => [],
        resolveWebshop: async () => [],
        createRun: async () => "run-1",
        hasMessage: async () => false,
        createPending: async () => "settlement-1",
        unpayableInvoiceNumbers: async (numbers: readonly string[]) => {
          assert.deepEqual(numbers, ["ACRW-2026/00002"]);
          return new Set(cancelled ? numbers : []);
        },
        resolveLocal: async () => [
          {
            referenceCode: "LOCAL-1",
            salesOrderId: "order-1",
            invoiceId: "invoice-1",
            invoiceNumber: "ACRW-2026/00001",
          },
          {
            referenceCode: "REMOTE-2",
            salesOrderId: "order-2",
            invoiceId: null,
            invoiceNumber: null,
          },
        ],
        manualLineResolutions: async () => [],
        saveProcessingResult: async (
          _id: string,
          _xlsx: unknown,
          _pdf: unknown,
          lines: readonly FoxpostResolvedLineInput[],
        ) => {
          savedLines = lines;
        },
        reportSource: async () => [
          {
            invoiceIssueDate: pdf.invoiceIssueDate,
            settlementCode: pdf.settlementCode,
            foxpostInvoiceNumber: pdf.invoiceNumber,
            collectedAmount: xlsx.collectedAmount,
            invoiceGrossAmount: pdf.invoiceGrossAmount,
            transferredAmount: xlsx.transferredAmount,
            invoiceNumbers: ["ACRW-2026/00001", "ACRW-2026/00002"],
            unresolvedLines: [],
          },
        ],
        saveReport: async () => {
          savedReport = true;
        },
        completeRun: async (runId: string, counts: Record<string, number>) => ({
          runId,
          status: "APPLIED" as const,
          ...counts,
        }),
        failRun: async () => undefined,
        markError: async () => undefined,
      } as unknown as FoxpostSettlementRepository;
      const service = new FoxpostSettlementService(
        {
          listCandidateMessageIds: async () => ["message-1"],
          getMessage: async () => ({
            id: "message-1",
            threadId: "thread-1",
            internalDate: new Date(),
            subject: "Foxpost",
            from: "Foxpost",
            xlsx: {
              attachmentId: "xlsx-1",
              filename: "foxpost.xlsx",
              mimeType:
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              buffer: Buffer.from("xlsx"),
            },
            pdf: {
              attachmentId: "pdf-1",
              filename: "invoice.pdf",
              mimeType: "application/pdf",
              buffer: Buffer.from("pdf"),
            },
          }),
        } as unknown as FoxpostGmailClient,
        {
          parseXlsx: async () => xlsx,
          parsePdf: async () => pdf,
        } as unknown as FoxpostSettlementParser,
        repository,
        {
          build: async () => ({
            filename: "foxpost-2026-08.xlsx",
            buffer: Buffer.from("report"),
            settlementCount: 1,
            invoiceCount: 2,
            collectedAmount: 30_000,
            invoiceGrossAmount: 3_000,
            transferredAmount: 27_000,
          }),
        } as unknown as FoxpostMonthlyReportXlsx,
        { getToken: async () => "unas-token" } as UnasAuthService,
        {
          getOrderByKey: async (_token: string, key: string) => {
            unasCalls += 1;
            assert.equal(key, "REMOTE-2");
            return {
              key,
              invoiceStatus: "BILLED",
              invoiceNumber: "ACRW-2026/00002",
            };
          },
        } as unknown as UnasApiClient,
      );

      const result = await service.sync("MANUAL");
      assert.equal(result.createdCount, 1);
      assert.equal(result.needsReviewCount, cancelled ? 1 : 0);
      assert.equal(unasCalls, 1);
      assert.equal(savedLines[0]?.resolutionSource, "LOCAL");
      assert.equal(savedLines[0]?.invoiceNumber, "ACRW-2026/00001");
      assert.equal(savedLines[1]?.resolutionSource, cancelled ? null : "UNAS");
      assert.equal(
        savedLines[1]?.status,
        cancelled ? "INVOICE_NOT_FOUND" : "MATCHED",
      );
      assert.equal(
        savedLines[1]?.errorCode,
        cancelled ? "FOXPOST_INVOICE_NOT_PAYABLE" : null,
      );
      assert.equal(savedLines[1]?.salesOrderId, "order-2");
      assert.equal(
        savedLines[1]?.invoiceNumber,
        cancelled ? null : "ACRW-2026/00002",
      );
      assert.equal(savedReport, true);
    });

  it("refuses a manual approval by an invoice cancelled at Számlázz.hu, and changes nothing", async () => {
    const service = new FoxpostSettlementService(
      {} as FoxpostGmailClient,
      {} as FoxpostSettlementParser,
      {
        cancelledInvoiceNumbers: async (numbers: readonly string[]) =>
          new Set(numbers),
        approveLine: async () => assert.fail("the line was approved"),
      } as unknown as FoxpostSettlementRepository,
      {} as FoxpostMonthlyReportXlsx,
      {} as UnasAuthService,
      {} as UnasApiClient,
    );
    await assert.rejects(
      service.approveLine(
        "settlement-1",
        "line-1",
        {
          invoiceNumber: " ACRW-2026/00483 ",
          expectedUpdatedAt: "2026-08-15T08:00:00.000Z",
        },
        "user-1",
      ),
      {
        status: 400,
        message: /ACRW-2026\/00483 számla érvénytelenítve van/,
      },
    );
  });

  it("refuses a manual approval by an invoice the OS has as dead, and changes nothing", async () => {
    const service = new FoxpostSettlementService(
      {} as FoxpostGmailClient,
      {} as FoxpostSettlementParser,
      {
        cancelledInvoiceNumbers: async () => new Set<string>(),
        deadOutboundInvoiceNumbers: async (numbers: readonly string[]) =>
          new Set(numbers.filter((number) => number === "ACRW-2026/00484")),
        approveLine: async () => assert.fail("the line was approved"),
      } as unknown as FoxpostSettlementRepository,
      {} as FoxpostMonthlyReportXlsx,
      {} as UnasAuthService,
      {} as UnasApiClient,
    );
    await assert.rejects(
      service.approveLine(
        "settlement-1",
        "line-1",
        {
          invoiceNumber: " ACRW-2026/00484 ",
          expectedUpdatedAt: "2026-08-15T08:00:00.000Z",
        },
        "user-1",
      ),
      { status: 400, message: /ACRW-2026\/00484 számla sztornózott/ },
    );
  });

  it("stores a manual invoice approval and regenerates the affected monthly report", async () => {
    let approvalInput: Record<string, unknown> | undefined;
    let savedReportCount = 0;
    let buildCount = 0;
    const detail = {
      id: "settlement-1",
      gmailMessageId: "message-1",
      xlsxFileName: "foxpost.xlsx",
      pdfFileName: "invoice.pdf",
      currency: "HUF",
      status: "COMPLETED" as const,
      matchedLineCount: 1,
      unresolvedLineCount: 0,
      createdAt: "2026-08-06T12:00:00.000Z",
      lines: [],
    };
    const repository = {
      outboundInvoicesByNumber: async () => [],
      cancelledInvoiceNumbers: async () => new Set<string>(),
      deadOutboundInvoiceNumbers: async () => new Set<string>(),
      approveLine: async (input: Record<string, unknown>) => {
        approvalInput = input;
        return { year: 2026, month: 8 };
      },
      reportSource: async () => [
        {
          invoiceIssueDate: new Date("2026-08-06T00:00:00.000Z"),
          settlementCode: "26H31",
          foxpostInvoiceNumber: "FX01015386",
          collectedAmount: 4_000,
          invoiceGrossAmount: 1_000,
          transferredAmount: 3_000,
          invoiceNumbers: ["ACRW-2026/00400"],
          unresolvedLines: [],
        },
      ],
      saveReport: async () => {
        savedReportCount += 1;
      },
      detail: async () => detail,
    } as unknown as FoxpostSettlementRepository;
    const service = new FoxpostSettlementService(
      {} as FoxpostGmailClient,
      {} as FoxpostSettlementParser,
      repository,
      {
        build: async () => {
          buildCount += 1;
          return {
            filename: "foxpost-2026-08.xlsx",
            buffer: Buffer.from("fresh-report"),
            settlementCount: 1,
            invoiceCount: 1,
            collectedAmount: 4_000,
            invoiceGrossAmount: 1_000,
            transferredAmount: 3_000,
          };
        },
      } as unknown as FoxpostMonthlyReportXlsx,
      {} as UnasAuthService,
      {} as UnasApiClient,
    );

    const result = await service.approveLine(
      "settlement-1",
      "line-1",
      {
        invoiceNumber: "  ACRW-2026/00400  ",
        expectedUpdatedAt: "2026-08-15T08:00:00.000Z",
      },
      "user-1",
    );

    assert.equal(approvalInput?.invoiceNumber, "ACRW-2026/00400");
    assert.equal(approvalInput?.actorUserId, "user-1");
    assert.equal(savedReportCount, 1);
    assert.equal(result.reportRegenerated, true);
    assert.equal(result.settlement.status, "COMPLETED");

    const download = await service.downloadReport(2026, 8);
    assert.equal(savedReportCount, 1);
    assert.equal(buildCount, 2);
    assert.equal(download.buffer.toString(), "fresh-report");
  });

  it("regenerates a downloadable report even when a settlement still needs review", async () => {
    let savedLines: readonly FoxpostResolvedLineInput[] = [];
    let reportBuilt = false;
    const xlsx = {
      partnerCode: "W0166840",
      settlementCode: "26H27",
      periodStart: new Date("2026-07-06T00:00:00.000Z"),
      periodEnd: new Date("2026-07-12T00:00:00.000Z"),
      collectedAmount: 4_000,
      invoiceGrossAmount: 1_000,
      transferredAmount: 3_000,
      currency: "HUF",
      lines: [
        {
          sourceRowNumber: 14,
          referenceCode: "ACRW-2026/00400",
          transactionDate: new Date("2026-07-09T00:00:00.000Z"),
          recipientName: "Kovács András",
          parcelBarcode: "CLFOX123",
          collectedAmount: 4_000,
        },
      ],
    };
    const pdf = {
      partnerCode: "W0166840",
      settlementCode: "26H27",
      periodStart: xlsx.periodStart,
      periodEnd: xlsx.periodEnd,
      invoiceNumber: "FX01010000",
      invoiceIssueDate: new Date("2026-07-16T00:00:00.000Z"),
      invoiceGrossAmount: 1_000,
      currency: "HUF",
    };
    const repository = {
      outboundInvoicesByNumber: async () => [],
      storedSource: async () => ({
        xlsx: Buffer.from("xlsx"),
        pdf: Buffer.from("pdf"),
      }),
      cancelledInvoiceNumbers: async () => new Set<string>(),
      unpayableInvoiceNumbers: async () => new Set<string>(),
      resolveLocal: async () => [],
      resolveWebshop: async () => [],
      manualLineResolutions: async () => [],
      saveProcessingResult: async (
        _id: string,
        _xlsx: unknown,
        _pdf: unknown,
        lines: readonly FoxpostResolvedLineInput[],
      ) => {
        savedLines = lines;
      },
      reportSource: async () => [
        {
          invoiceIssueDate: pdf.invoiceIssueDate,
          settlementCode: pdf.settlementCode,
          foxpostInvoiceNumber: pdf.invoiceNumber,
          collectedAmount: xlsx.collectedAmount,
          invoiceGrossAmount: pdf.invoiceGrossAmount,
          transferredAmount: xlsx.transferredAmount,
          invoiceNumbers: [],
          unresolvedLines: [
            {
              gmailMessageId: "message-1",
              gmailSubject: "Foxpost",
              sourceRowNumber: 14,
              referenceCode: "ACRW-2026/00400",
              transactionDate: xlsx.lines[0]!.transactionDate,
              recipientName: "Kovács András",
              parcelBarcode: "CLFOX123",
              collectedAmount: 4_000,
              status: "ORDER_NOT_FOUND" as const,
              errorCode: "FOXPOST_UNAS_ORDER_NOT_FOUND",
            },
          ],
        },
      ],
      saveReport: async () => undefined,
      detail: async () => ({
        id: "settlement-1",
        gmailMessageId: "message-1",
        xlsxFileName: "foxpost.xlsx",
        pdfFileName: "invoice.pdf",
        currency: "HUF",
        status: "NEEDS_REVIEW" as const,
        matchedLineCount: 0,
        unresolvedLineCount: 1,
        createdAt: "2026-07-16T12:00:00.000Z",
        lines: [],
      }),
      markError: async () => undefined,
    } as unknown as FoxpostSettlementRepository;
    const service = new FoxpostSettlementService(
      {} as FoxpostGmailClient,
      {
        parseXlsx: async () => xlsx,
        parsePdf: async () => pdf,
      } as unknown as FoxpostSettlementParser,
      repository,
      {
        build: async (
          _year: number,
          _month: number,
          source: readonly FoxpostReportSettlement[],
        ) => {
          reportBuilt = true;
          assert.equal(source[0]?.unresolvedLines.length, 1);
          return {
            filename: "foxpost-2026-07.xlsx",
            buffer: Buffer.from("report"),
            settlementCount: 1,
            invoiceCount: 0,
            collectedAmount: 4_000,
            invoiceGrossAmount: 1_000,
            transferredAmount: 3_000,
          };
        },
      } as unknown as FoxpostMonthlyReportXlsx,
      { getToken: async () => "unas-token" } as UnasAuthService,
      { getOrderByKey: async () => null } as unknown as UnasApiClient,
    );

    const result = await service.reprocess("settlement-1");

    assert.equal(savedLines[0]?.status, "ORDER_NOT_FOUND");
    assert.equal(reportBuilt, true);
    assert.equal(result.reportRegenerated, true);
    assert.equal(result.settlement.status, "NEEDS_REVIEW");
  });

  it("skips a mail that is not a Foxpost settlement: nothing stored, counted as skipped", async () => {
    let stored = 0;
    const service = new FoxpostSettlementService(
      {
        listCandidateMessageIds: async () => ["gls-1"],
        getMessage: async () => {
          throw new FoxpostForeignMessageError(
            "SettlementDocument_HU00000000_20260918.xlsx",
            "InvoiceDocument_HU00000000_20260918.pdf",
          );
        },
      } as unknown as FoxpostGmailClient,
      {} as FoxpostSettlementParser,
      {
        createRun: async () => "run-1",
        hasMessage: async () => false,
        createPending: async () => {
          stored += 1;
          return "settlement-1";
        },
        markError: async () => {
          stored += 1;
        },
        completeRun: async (_runId: string, counts: object) => counts,
      } as unknown as FoxpostSettlementRepository,
      {} as FoxpostMonthlyReportXlsx,
      {} as UnasAuthService,
      {} as UnasApiClient,
    );
    const result = await service.sync("MANUAL");
    assert.equal(stored, 0);
    assert.equal(result.skippedCount, 1);
    assert.equal(result.failedCount, 0);
    assert.equal(result.createdCount, 0);
  });

  describe("references that are webshop order numbers", () => {
    type WebshopResolution = {
      referenceCode: string;
      webshopOrderIds: string[];
      invoices: Array<{ id: string; invoiceNumber: string }>;
    };
    function service(webshop: WebshopResolution[], unasKeys: string[] = []) {
      const asked: string[][] = [];
      const repository = {
        cancelledInvoiceNumbers: async () => new Set<string>(),
        unpayableInvoiceNumbers: async () => new Set<string>(),
        resolveLocal: async () => [],
        outboundInvoicesByNumber: async () => [],
        resolveWebshop: async (references: readonly string[]) => {
          asked.push([...references]);
          return webshop.filter((row) =>
            references.includes(row.referenceCode),
          );
        },
      } as unknown as FoxpostSettlementRepository;
      const instance = new FoxpostSettlementService(
        {} as FoxpostGmailClient,
        {} as FoxpostSettlementParser,
        repository,
        {} as FoxpostMonthlyReportXlsx,
        { getToken: async () => "unas-token" } as UnasAuthService,
        {
          getOrderByKey: async (_token: string, key: string) => {
            unasKeys.push(key);
            return null;
          },
        } as unknown as UnasApiClient,
      );
      return {
        asked,
        resolve: (lines: unknown[]) =>
          (
            instance as unknown as {
              resolveLines(
                lines: unknown[],
              ): Promise<Array<Record<string, unknown>>>;
            }
          ).resolveLines(lines),
      };
    }
    const line = (referenceCode: string, sourceRowNumber = 1) => ({
      sourceRowNumber,
      referenceCode,
      transactionDate: new Date("2026-11-03T00:00:00.000Z"),
      recipientName: null,
      parcelBarcode: "CLFOX0000000001",
      collectedAmount: 12_000,
    });

    it("matches the Medusa order number to the webshop order and its issued invoice, without a UNAS call", async () => {
      const unasKeys: string[] = [];
      const { resolve } = service(
        [
          {
            referenceCode: "611",
            webshopOrderIds: ["order_01JWEBSHOP611"],
            invoices: [{ id: "invoice-611", invoiceNumber: "ACRW-2026/00611" }],
          },
        ],
        unasKeys,
      );
      const [row] = await resolve([line("611")]);
      assert.equal(row?.status, "MATCHED");
      assert.equal(row?.resolutionSource, "WEBSHOP");
      assert.equal(row?.webshopOrderId, "order_01JWEBSHOP611");
      assert.equal(row?.invoiceId, "invoice-611");
      assert.equal(row?.invoiceNumber, "ACRW-2026/00611");
      assert.equal(row?.salesOrderId, null);
      assert.equal(row?.errorCode, null);
      assert.deepEqual(unasKeys, []);
    });

    it("keeps the order link and asks for review when the webshop order has no issued invoice yet", async () => {
      const unasKeys: string[] = [];
      const { resolve } = service(
        [{ referenceCode: "612", webshopOrderIds: ["order_B"], invoices: [] }],
        unasKeys,
      );
      const [row] = await resolve([line("612")]);
      assert.equal(row?.status, "INVOICE_NOT_FOUND");
      assert.equal(row?.webshopOrderId, "order_B");
      assert.equal(row?.invoiceNumber, null);
      assert.equal(row?.resolutionSource, null);
      assert.equal(row?.errorCode, "FOXPOST_WEBSHOP_INVOICE_NOT_FOUND");
      assert.deepEqual(unasKeys, []);
    });

    it("says why a line stays open when the invoice found for it cannot be marked as paid", async () => {
      const dead = "ACRW-2026/00009";
      const repository = {
        unpayableInvoiceNumbers: async (numbers: readonly string[]) =>
          new Set(numbers.filter((number) => number === dead)),
        resolveLocal: async () => [
          {
            referenceCode: "700-1",
            salesOrderId: "order-700",
            invoiceId: null,
            invoiceNumber: null,
            unpayable: true,
          },
        ],
        outboundInvoicesByNumber: async () => [],
        resolveWebshop: async () => [
          {
            referenceCode: "615",
            webshopOrderIds: ["order_E"],
            invoices: [],
            unpayable: true,
          },
        ],
      } as unknown as FoxpostSettlementRepository;
      const instance = new FoxpostSettlementService(
        {} as FoxpostGmailClient,
        {} as FoxpostSettlementParser,
        repository,
        {} as FoxpostMonthlyReportXlsx,
        { getToken: async () => "unas-token" } as UnasAuthService,
        { getOrderByKey: async () => null } as unknown as UnasApiClient,
      );
      const rows = await (
        instance as unknown as {
          resolveLines(
            lines: unknown[],
          ): Promise<Array<Record<string, unknown>>>;
        }
      ).resolveLines([line("700-1", 1), line("615", 2), line(dead, 3)]);
      assert.deepEqual(
        rows.map((row) => [row.status, row.invoiceNumber, row.errorCode]),
        rows.map(() => [
          "INVOICE_NOT_FOUND",
          null,
          "FOXPOST_INVOICE_NOT_PAYABLE",
        ]),
      );
      assert.equal(rows.length, 3);
    });

    it("does not guess when the reference names two webshop orders or two live invoices", async () => {
      const { resolve } = service([
        {
          referenceCode: "613",
          webshopOrderIds: ["order_C1", "order_C2"],
          invoices: [{ id: "i-1", invoiceNumber: "ACRW-2026/00001" }],
        },
        {
          referenceCode: "614",
          webshopOrderIds: ["order_D"],
          invoices: [
            { id: "i-2", invoiceNumber: "ACRW-2026/00002" },
            { id: "i-3", invoiceNumber: "ACRW-2026/00003" },
          ],
        },
      ]);
      const rows = await resolve([line("613", 1), line("614", 2)]);
      assert.deepEqual(
        rows.map((row) => [
          row.status,
          row.webshopOrderId,
          row.invoiceNumber,
          row.errorCode,
        ]),
        [
          [
            "ORDER_NOT_FOUND",
            null,
            null,
            "FOXPOST_WEBSHOP_REFERENCE_AMBIGUOUS",
          ],
          [
            "INVOICE_NOT_FOUND",
            "order_D",
            null,
            "FOXPOST_WEBSHOP_INVOICE_AMBIGUOUS",
          ],
        ],
      );
    });

    it("looks up only the references no UNAS order or invoice number claimed, and still falls back to UNAS for the rest", async () => {
      const unasKeys: string[] = [];
      const { asked, resolve } = service([], unasKeys);
      const [row] = await resolve([line("47679-279201")]);
      assert.deepEqual(asked, [["47679-279201"]]);
      assert.equal(row?.status, "ORDER_NOT_FOUND");
      assert.equal(row?.webshopOrderId ?? null, null);
      assert.deepEqual(unasKeys, ["47679-279201"]);
    });
  });

  describe("references that are invoice numbers", () => {
    function service(
      existing: string[],
      unasKeys: string[] = [],
      detailLines: Array<{ referenceCode: string; status: string }> = [],
    ) {
      const repository = {
        cancelledInvoiceNumbers: async () => new Set<string>(),
        unpayableInvoiceNumbers: async () => new Set<string>(),
        resolveLocal: async () => [],
        resolveWebshop: async () => [],
        outboundInvoicesByNumber: async (numbers: readonly string[]) =>
          numbers
            .filter((number) => existing.includes(number))
            .map((number) => ({
              id: `invoice-${number}`,
              invoiceNumber: number,
              salesOrderId: null,
            })),
        detail: async () => ({
          id: "settlement-1",
          lines: detailLines.map((line, index) => ({
            id: `line-${index}`,
            ...line,
          })),
        }),
      } as unknown as FoxpostSettlementRepository;
      return new FoxpostSettlementService(
        {} as FoxpostGmailClient,
        {} as FoxpostSettlementParser,
        repository,
        {} as FoxpostMonthlyReportXlsx,
        { getToken: async () => "unas-token" } as UnasAuthService,
        {
          getOrderByKey: async (_token: string, key: string) => {
            unasKeys.push(key);
            return null;
          },
        } as unknown as UnasApiClient,
      );
    }
    const line = (referenceCode: string) => ({
      sourceRowNumber: 1,
      referenceCode,
      transactionDate: new Date("2026-08-20T00:00:00.000Z"),
      recipientName: null,
      parcelBarcode: null,
      collectedAmount: 1_000,
    });

    it("matches a reference that is an outgoing invoice number we have, without a webshop call", async () => {
      const asked: string[] = [];
      const lines = await (
        service(["ACRW-2026/00469"], asked) as unknown as {
          resolveLines(
            lines: unknown[],
          ): Promise<Array<Record<string, unknown>>>;
        }
      ).resolveLines([line("ACRW-2026/00469"), line("ACRW-2026/00999")]);
      assert.deepEqual(
        lines.map((row) => [row.status, row.invoiceNumber, row.invoiceId]),
        [
          ["MATCHED", "ACRW-2026/00469", "invoice-ACRW-2026/00469"],
          ["ORDER_NOT_FOUND", null, null],
        ],
      );
      // only the number we do not have went on to the webshop lookup
      assert.deepEqual(asked, ["ACRW-2026/00999"]);
    });

    it("suggests a prefix only when exactly one series has the number, and says when none does", async () => {
      const detail = await service(
        ["ACRB-2026/00011", "ACRW-2026/00022", "ACRB-2026/00022"],
        [],
        [
          { referenceCode: "2026/00011", status: "ORDER_NOT_FOUND" },
          { referenceCode: "2026/00022", status: "ORDER_NOT_FOUND" },
          { referenceCode: "2026/00033", status: "ORDER_NOT_FOUND" },
          { referenceCode: "ACRW-2026/00044", status: "ORDER_NOT_FOUND" },
          { referenceCode: "47679-174059", status: "ORDER_NOT_FOUND" },
        ],
      ).detail("settlement-1");
      assert.deepEqual(
        detail.lines.map((row) => [
          row.referenceCode,
          row.suggestedInvoiceNumber,
          row.referenceInvoiceMissing,
        ]),
        [
          // exactly one series has it: suggested
          ["2026/00011", "ACRB-2026/00011", undefined],
          // both series have it: no guess, and not "missing" either
          ["2026/00022", undefined, undefined],
          // measured on production: neither series has it
          ["2026/00033", undefined, true],
          ["ACRW-2026/00044", undefined, true],
          // an order key is not an invoice number: no hint
          ["47679-174059", undefined, undefined],
        ],
      );
    });
  });
});
