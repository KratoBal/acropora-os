import { createHash } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type { IcpDocumentReadSummary, IcpReadFailure } from "@acropora/types";

import type { IcpReadReport } from "./icp-reading.js";

export type IcpPersistOutcome = "READ" | "CONFLICT";

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * WHAT A READING LEAVES IN THE DATABASE (task os-icp-faunamarin, slice 2). Everything about one document is ONE transaction: the report,
 * its results and the document's read record are written together or not at all, and a second reading of the same report never leaves a
 * second report or doubled results behind.
 *
 * THE KEY OF A REPORT IS (laboratory, analysis number). The same report again for the SAME aquarium replaces the results, repoints the
 * report to the newer document and marks the older document SUPERSEDED; for ANOTHER aquarium nothing is written and the document says
 * CONFLICT.
 */
@Injectable()
export class IcpReportRepository {
  /** The sampling day already stored for this document's report, so that reading it again does not ask for it again. */
  async sampledAtOf(documentId: string): Promise<string | undefined> {
    const read = await prisma.icpDocumentRead.findUnique({
      where: { documentId },
      select: { report: { select: { sampledAt: true } } },
    });
    return read?.report?.sampledAt?.toISOString().slice(0, 10);
  }

  async persistRead(input: {
    aquariumId: string;
    documentId: string;
    report: IcpReadReport;
    bytes: Uint8Array;
  }): Promise<IcpPersistOutcome> {
    // two uploads of the same report at once race on the unique key: the loser retries and sees the winner's report
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await prisma.$transaction((tx) => this.write(tx, input));
      } catch (error) {
        if (
          attempt === 0 &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        )
          continue;
        throw error;
      }
    }
  }

  private async write(
    tx: Prisma.TransactionClient,
    input: {
      aquariumId: string;
      documentId: string;
      report: IcpReadReport;
      bytes: Uint8Array;
    },
  ): Promise<IcpPersistOutcome> {
    const { aquariumId, documentId, report } = input;
    const existing = await tx.icpReport.findUnique({
      where: {
        laboratoryCode_reportNumber: {
          laboratoryCode: report.laboratoryCode,
          reportNumber: report.reportNumber,
        },
      },
      select: { id: true, aquariumId: true, documentId: true },
    });
    if (existing && existing.aquariumId !== aquariumId) {
      await this.upsertRead(tx, aquariumId, documentId, "CONFLICT", null, null);
      return "CONFLICT";
    }
    const reportData = {
      aquariumId,
      kind: report.organic ? ("ORGANIC" as const) : ("INORGANIC" as const),
      unmeasuredRows: report.organic?.notMeasured ?? null,
      sampleNumber: report.sampleNumber,
      sampledAt: new Date(`${report.sampledAt}T00:00:00.000Z`),
      sourceFileHash: createHash("sha256").update(input.bytes).digest("hex"),
      documentId,
    };
    const results = report.results.map((r) => ({
      sampleKind: r.sampleKind,
      elementCode: r.elementCode,
      value: r.value,
      notDetected: r.notDetected,
      unit: r.unit,
      minimum: r.minimum,
      maximum: r.maximum,
      target: r.target,
      labRating: r.labRating ?? null,
    }));
    const organic = (report.organic?.rows ?? []).map((r) => ({
      groupCode: r.groupCode,
      name: r.name,
      value: r.value,
      notDetected: r.notDetected,
      unit: r.unit,
      ideal: r.ideal,
      idealNotDetected: r.idealNotDetected,
      labRating: r.labRating ?? null,
    }));
    const screening = (report.organic?.screening ?? []).map((h) => ({
      name: h.name,
      category: h.category,
      signal: h.signal,
    }));
    let reportId: string;
    if (existing) {
      reportId = existing.id;
      // the report moves to this document: free the unique documentId on the old holder first (it is the same row, so only the
      // older document's READ record needs to change)
      await tx.icpResult.deleteMany({ where: { reportId } });
      await tx.icpOrganicResult.deleteMany({ where: { reportId } });
      await tx.icpScreeningHit.deleteMany({ where: { reportId } });
      await tx.icpReport.update({ where: { id: reportId }, data: reportData });
      await tx.icpResult.createMany({
        data: results.map((r) => ({ ...r, reportId })),
      });
      await tx.icpOrganicResult.createMany({
        data: organic.map((r) => ({ ...r, reportId })),
      });
      await tx.icpScreeningHit.createMany({
        data: screening.map((h) => ({ ...h, reportId })),
      });
      if (existing.documentId && existing.documentId !== documentId)
        await this.upsertRead(
          tx,
          aquariumId,
          existing.documentId,
          "SUPERSEDED",
          null,
          null,
        );
    } else {
      const created = await tx.icpReport.create({
        data: {
          ...reportData,
          laboratoryCode: report.laboratoryCode,
          reportNumber: report.reportNumber,
          results: { create: results },
          organicResults: { create: organic },
          screeningHits: { create: screening },
        },
        select: { id: true },
      });
      reportId = created.id;
    }
    await this.writeLetter(tx, reportId, report.organic?.letter ?? null);
    await this.upsertRead(tx, aquariumId, documentId, "READ", null, reportId);
    return "READ";
  }

  /** The same letter read again keeps its summary and approval; another one starts over, and none takes them away. */
  private async writeLetter(
    tx: Prisma.TransactionClient,
    reportId: string,
    text: string | null,
  ): Promise<void> {
    const kept = await tx.icpLabLetter.findUnique({
      where: { reportId },
      select: { text: true },
    });
    if (kept && kept.text === text) return;
    if (kept) await tx.icpLabLetter.delete({ where: { reportId } });
    if (text) await tx.icpLabLetter.create({ data: { reportId, text } });
  }

  /**
   * A FAILED READING KEEPS THE DOCUMENT AND SAYS WHY. It never takes away values an earlier reading of the SAME document produced (a
   * timeout on a re-read is not a verdict on the report).
   */
  async recordFailure(
    aquariumId: string,
    documentId: string,
    code: IcpReadFailure,
  ): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const kept = await tx.icpReport.count({ where: { documentId } });
      if (kept > 0) return;
      await this.upsertRead(
        tx,
        aquariumId,
        documentId,
        "UNREADABLE",
        code,
        null,
      );
    });
  }

  /** Inside the unlink transaction: the document is no longer this aquarium's, so neither are its values nor its read record. */
  async forgetDocument(
    tx: Prisma.TransactionClient,
    aquariumId: string,
    documentId: string,
  ): Promise<void> {
    await tx.icpReport.deleteMany({ where: { documentId, aquariumId } });
    await tx.icpDocumentRead.deleteMany({ where: { documentId, aquariumId } });
  }

  async summaries(
    aquariumId: string,
    documentIds: readonly string[],
  ): Promise<Map<string, IcpDocumentReadSummary>> {
    const rows = await prisma.icpDocumentRead.findMany({
      where: { aquariumId, documentId: { in: [...documentIds] } },
      select: {
        documentId: true,
        status: true,
        reasonCode: true,
        report: {
          select: {
            laboratoryCode: true,
            reportNumber: true,
            sampleNumber: true,
            sampledAt: true,
          },
        },
      },
    });
    return new Map(
      rows.map((row) => [
        row.documentId,
        {
          status: row.status,
          reasonCode: row.reasonCode as IcpReadFailure | null,
          report: row.report
            ? {
                laboratoryCode: row.report.laboratoryCode,
                reportNumber: row.report.reportNumber,
                sampleNumber: row.report.sampleNumber,
                sampledAt: day(row.report.sampledAt),
              }
            : null,
        },
      ]),
    );
  }

  private async upsertRead(
    tx: Prisma.TransactionClient,
    aquariumId: string,
    documentId: string,
    status: "READ" | "UNREADABLE" | "CONFLICT" | "SUPERSEDED",
    reasonCode: IcpReadFailure | null,
    reportId: string | null,
  ): Promise<void> {
    const readData = {
      aquariumId,
      status,
      reasonCode,
      reportId,
      readAt: new Date(),
    };
    await tx.icpDocumentRead.upsert({
      where: { documentId },
      create: { documentId, ...readData },
      update: readData,
    });
  }
}
