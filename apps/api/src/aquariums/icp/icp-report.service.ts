import { Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@acropora/database";
import type { IcpDocumentReadSummary, IcpReadFailure } from "@acropora/types";

import {
  PdfPageLimitError,
  pdfTextLines,
} from "../../purchasing/supplier-invoice-import/pdf-text-lines.js";
import { SupplierInvoiceImportError } from "../../purchasing/supplier-invoice-import/supplier-invoice-import.error.js";
import { IcpReadError } from "./icp-lab-adapter.js";
import {
  ICP_LAB_ADAPTERS,
  readIcpLines,
  type IcpReadReport,
} from "./icp-reading.js";
import { IcpReportRepository } from "./icp-report.repository.js";

/** THE LIMITS OF THE SYNCHRONOUS READ (barracuda, plan review 70482, point a): a PDF is an untrusted input and the read runs in the upload's request. */
export const ICP_READ_MAX_PAGES = 20;
export const ICP_READ_TIMEOUT_MS = 10_000;
/** ONE REQUEST, ONE DEADLINE (barracuda, #3425 review): ten files of one upload share it; the rest are TIMEOUT and the Újra button makes up for them. */
export const ICP_READ_REQUEST_BUDGET_MS = 20_000;

export type IcpLinesReader = (bytes: Uint8Array) => Promise<string[]>;

export interface IcpReadOptions {
  /** the PDF text reader; a test replaces it (a slow one, a failing one) */
  lines?: IcpLinesReader;
  timeoutMs?: number;
  /** the moment "today" is taken from (a test sets it) */
  now?: Date;
  /** the sampling day a person gave, for a report that prints none */
  sampledAt?: string;
}

const budapestDay = (now: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Budapest" }).format(now);

const defaultLines: IcpLinesReader = (bytes) =>
  pdfTextLines(bytes, { maxPages: ICP_READ_MAX_PAGES });

/**
 * READING AN ICP_RESULT DOCUMENT AND KEEPING WHAT CAME OUT OF IT (task os-icp-faunamarin, slice 2). Never throws for a bad document: a
 * failure is a recorded `UNREADABLE` with a code of the closed list, and the upload that asked for the reading is never failed by it.
 */
@Injectable()
export class IcpReportService {
  private readonly logger = new Logger(IcpReportService.name);

  constructor(private readonly repository: IcpReportRepository) {}

  async readDocument(
    aquariumId: string,
    documentId: string,
    bytes: Uint8Array,
    options: IcpReadOptions = {},
  ): Promise<IcpDocumentReadSummary> {
    const failure = await this.read(aquariumId, documentId, bytes, options);
    if (failure)
      await this.repository.recordFailure(aquariumId, documentId, failure);
    const summary = (
      await this.repository.summaries(aquariumId, [documentId])
    ).get(documentId);
    return (
      summary ?? { status: "UNREADABLE", reasonCode: failure, report: null }
    );
  }

  /** The read itself: `null` when a report was written (or a conflict recorded), otherwise the failure code. */
  private async read(
    aquariumId: string,
    documentId: string,
    bytes: Uint8Array,
    options: IcpReadOptions,
  ): Promise<IcpReadFailure | null> {
    const timeoutMs = options.timeoutMs ?? ICP_READ_TIMEOUT_MS;
    // the request's budget is spent: the reader is not even started
    if (timeoutMs <= 0) return "TIMEOUT";
    // one budget for the text, the screening and the marks together
    const deadline = Date.now() + timeoutMs;
    const left = () => Math.max(deadline - Date.now(), 0);
    let lines: string[];
    try {
      lines = await withTimeout(
        (options.lines ?? defaultLines)(bytes),
        timeoutMs,
      );
    } catch (error) {
      if (error instanceof IcpReadError) return error.code;
      if (error instanceof PdfPageLimitError) return "TOO_LARGE";
      if (error instanceof SupplierInvoiceImportError) return "PDF_INVALID";
      this.logger.warn(
        `ICP read of ${documentId}: ${(error as Error).message}`,
      );
      return "PDF_INVALID";
    }
    const today = budapestDay(options.now ?? new Date());
    let outcome = readIcpLines(lines, { today, sampledAt: options.sampledAt });
    // only when a day is missing is the stored one looked up: a report that prints its own never needs it
    if (!outcome.ok && outcome.failure === "SAMPLING_DATE_NEEDED") {
      const stored = options.sampledAt
        ? undefined
        : await this.repository.sampledAtOf(documentId);
      if (stored) outcome = readIcpLines(lines, { today, sampledAt: stored });
    }
    if (!outcome.ok) return outcome.failure;
    let report = outcome.report;
    const screening = ICP_LAB_ADAPTERS.find(
      (a) => a.key === outcome.adapterKey,
    )?.readScreening;
    if (report.organic && screening) {
      try {
        report = {
          ...report,
          organic: {
            ...report.organic,
            screening: await withTimeout(screening(bytes), left()),
          },
        };
      } catch (error) {
        if (error instanceof IcpReadError) return error.code;
        this.logger.warn(
          `ICP screening of ${documentId}: ${(error as Error).message}`,
        );
        return "PDF_INVALID";
      }
    }
    // a failed SAVE is the document's recorded state too (barracuda): otherwise the surface would say nothing and offer no retry
    try {
      await this.repository.persistRead({
        aquariumId,
        documentId,
        report: await this.marked(outcome.adapterKey, report, bytes, left()),
        bytes,
      });
    } catch (error) {
      this.logger.warn(
        `ICP save of ${documentId}: ${(error as Error).message}`,
      );
      return "STORE_UNAVAILABLE";
    }
    return null;
  }

  /** The report with the laboratory's colour marks where its adapter reads them; without them when that fails: never a failed read. */
  private async marked(
    adapterKey: string,
    report: IcpReadReport,
    bytes: Uint8Array,
    timeoutMs: number,
  ): Promise<IcpReadReport> {
    const adapter = ICP_LAB_ADAPTERS.find((a) => a.key === adapterKey);
    // no time left: the report is saved without its marks
    if (!adapter?.readMarks || timeoutMs <= 0) return report;
    try {
      const marks = await withTimeout(adapter.readMarks(bytes), timeoutMs);
      return {
        ...report,
        results: report.results.map((r) => ({
          ...r,
          labRating: marks.get(`${r.sampleKind}:${r.elementCode}`) ?? null,
        })),
        ...(report.organic
          ? {
              organic: {
                ...report.organic,
                rows: report.organic.rows.map((r) => ({
                  ...r,
                  labRating: marks.get(r.name) ?? null,
                })),
              },
            }
          : {}),
      };
    } catch (error) {
      this.logger.warn(`ICP marks: ${(error as Error).message}`);
      return report;
    }
  }

  summaries(aquariumId: string, documentIds: readonly string[]) {
    return this.repository.summaries(aquariumId, documentIds);
  }

  /** For the unlink transaction (`OwnedDocumentsService.unlink`): the values and the read record go with the document. */
  forget(tx: Prisma.TransactionClient, aquariumId: string, documentId: string) {
    return this.repository.forgetDocument(tx, aquariumId, documentId);
  }
}

class ReadTimeout extends IcpReadError {
  constructor() {
    super("TIMEOUT");
  }
}

/** A promise against the clock: the loser is left to finish and ignored (pdfjs cannot be cancelled half-way, but it yields between pages). */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ReadTimeout()), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    // the abandoned reader may still reject later: that must not become an unhandled rejection
    work.catch(() => undefined);
  }
}
