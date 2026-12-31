import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { OwnedDocumentsRepository } from "../../documents/owned-documents.repository.js";
import { OCEAMO_ORGANIC_LINES } from "../../testing/oceamo-organic-icp-lines.fixture.js";
import { screeningPdf } from "../../testing/oceamo-screening-pdf.js";
import { AquariumMeasurementsRepository } from "../aquarium-measurements.repository.js";
import { FAUNAMARIN_ICP_LINES } from "../../testing/faunamarin-icp-lines.fixture.js";
import { icpPdfFromLines } from "../../testing/icp-pdf-from-lines.js";
import { IcpReportRepository } from "./icp-report.repository.js";
import { IcpReportService } from "./icp-report.service.js";

/**
 * WHAT A READING LEAVES IN THE DATABASE, THROUGH A REAL PDF (task os-icp-faunamarin, slice 2). WHAT TURNS THIS RED:
 *   - a report not written, or its not-detected rows with a value, or the reverse-osmosis rows mixed into the tank's;
 *   - the same report read again (a second upload, a re-read) leaving a second report or doubled results, or the older document not
 *     marked superseded;
 *   - a report of another aquarium being overwritten instead of a CONFLICT;
 *   - a failed reading writing a report, or losing the document's story: the unreadable document keeps a read record with its code;
 *   - a failed RE-read taking away the values an earlier reading of the same document produced;
 *   - the PDF reader's time or page limit not holding (TIMEOUT, TOO_LARGE);
 *   - the delete not taking the values and the read record with it IN THE SAME TRANSACTION, whether the document goes or stays
 *     (it stays when another owner holds it).
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "ICPRD-";
const NOW = new Date("2026-12-11T12:00:00Z");

describe(
  "Az ICP-kiolvasas az adatbazisban",
  { skip: gate.mode === "skip" },
  () => {
    const service = new IcpReportService(new IcpReportRepository());
    const documentIds: string[] = [];
    const aquariumA = `${PREFIX}A`;
    const aquariumB = `${PREFIX}B`;
    let pdf: Buffer;

    async function document(name: string, ownerId?: string): Promise<string> {
      const row = await prisma.document.create({
        data: {
          kind: "INCOMING",
          fileName: `${PREFIX}${name}.pdf`,
          contentType: "application/pdf",
          sizeBytes: 1,
          sha256: "5".repeat(64),
          content: Uint8Array.from([5]),
          retentionClass: "HOST_LIFETIME",
          ...(ownerId
            ? {
                links: {
                  create: [
                    { ownerType: "AQUARIUM", ownerId, role: "ICP_RESULT" },
                  ],
                },
              }
            : {}),
        },
        select: { id: true },
      });
      documentIds.push(row.id);
      return row.id;
    }

    const read = (aquariumId: string, documentId: string, extra = {}) =>
      service.readDocument(aquariumId, documentId, pdf, { now: NOW, ...extra });

    const counts = async () => ({
      reports: await prisma.icpReport.count({
        where: { reportNumber: "341777", laboratoryCode: "FAUNAMARIN" },
      }),
      results: await prisma.icpResult.count({
        where: {
          report: { reportNumber: "341777", laboratoryCode: "FAUNAMARIN" },
        },
      }),
    });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      if (gate.mode !== "run") return;
      pdf = await icpPdfFromLines(FAUNAMARIN_ICP_LINES);
      // a previous run's leftovers would make the counts wrong
      await prisma.icpReport.deleteMany({
        where: { reportNumber: "341777", laboratoryCode: "FAUNAMARIN" },
      });
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await prisma.icpReport.deleteMany({
        where: { reportNumber: "341777", laboratoryCode: "FAUNAMARIN" },
      });
      await prisma.document.deleteMany({
        where: { fileName: { startsWith: PREFIX } },
      });
      nincsMaradek([
        {
          nev: "a suite ICP jelentese bent maradt",
          darab: (await counts()).reports,
        },
        {
          nev: "a suite dokumentuma bent maradt",
          darab: await prisma.document.count({
            where: { fileName: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite kiolvasasi sora bent maradt",
          darab: await prisma.icpDocumentRead.count({
            where: { documentId: { in: documentIds } },
          }),
        },
      ]);
    });

    it("reads a real PDF into a report: identity, tank and reverse-osmosis rows, not-detected rows without a value", async () => {
      const first = await document("first");
      const summary = await read(aquariumA, first);
      assert.equal(summary.status, "READ");
      assert.deepEqual(
        [
          summary.report?.laboratoryCode,
          summary.report?.reportNumber,
          summary.report?.sampleNumber,
          summary.report?.sampledAt,
        ],
        ["FAUNAMARIN", "341777", "21600777", "2026-11-02"],
      );
      const results = await prisma.icpResult.findMany({
        where: { report: { documentId: first } },
      });
      const pick = (kind: "TANK" | "RO_WATER", code: string) =>
        results.find((r) => r.sampleKind === kind && r.elementCode === code)!;
      assert.deepEqual(
        [
          pick("TANK", "Na").value?.toString(),
          pick("RO_WATER", "Na").value?.toString(),
          pick("TANK", "Co").value,
          pick("TANK", "Co").notDetected,
        ],
        ["10874", "1.9", null, true],
      );
      assert.ok(results.filter((r) => r.sampleKind === "TANK").length >= 25);
      assert.ok(results.some((r) => r.sampleKind === "RO_WATER"));
      const report = await prisma.icpReport.findFirstOrThrow({
        where: { documentId: first },
      });
      assert.equal(report.aquariumId, aquariumA);
      assert.match(report.sourceFileHash ?? "", /^[0-9a-f]{64}$/);
    });

    it("the same document read again, and the same report uploaded again, leave ONE report; the older document is superseded", async () => {
      const before1 = await counts();
      const [first] = (
        await prisma.icpReport.findMany({
          where: { reportNumber: "341777" },
          select: { documentId: true },
        })
      ).map((r) => r.documentId!);
      await read(aquariumA, first!);
      assert.deepEqual(await counts(), before1);
      const second = await document("second");
      const summary = await read(aquariumA, second);
      assert.equal(summary.status, "READ");
      assert.deepEqual(await counts(), before1);
      const report = await prisma.icpReport.findFirstOrThrow({
        where: { reportNumber: "341777" },
      });
      assert.equal(report.documentId, second);
      const olderRead = await prisma.icpDocumentRead.findUniqueOrThrow({
        where: { documentId: first! },
      });
      assert.deepEqual(
        [olderRead.status, olderRead.reportId],
        ["SUPERSEDED", null],
      );
    });

    it("the same report for ANOTHER aquarium is a CONFLICT and writes nothing", async () => {
      const before2 = await counts();
      const reportBefore = await prisma.icpReport.findFirstOrThrow({
        where: { reportNumber: "341777" },
      });
      const third = await document("third");
      const summary = await read(aquariumB, third);
      assert.deepEqual([summary.status, summary.report], ["CONFLICT", null]);
      assert.deepEqual(await counts(), before2);
      const reportAfter = await prisma.icpReport.findFirstOrThrow({
        where: { reportNumber: "341777" },
      });
      assert.deepEqual(
        [reportAfter.aquariumId, reportAfter.documentId],
        [reportBefore.aquariumId, reportBefore.documentId],
      );
    });

    it("a failed reading keeps the document with its code and writes no report; a failed RE-read does not take the values away", async () => {
      const other = await document("other-lab");
      const otherLab = await icpPdfFromLines(
        FAUNAMARIN_ICP_LINES.map((l) => l.replace(/Fauna Marin/g, "Other Lab")),
      );
      const summary = await service.readDocument(aquariumA, other, otherLab, {
        now: NOW,
      });
      assert.deepEqual(
        [summary.status, summary.reasonCode],
        ["UNREADABLE", "UNKNOWN_LAB"],
      );
      assert.equal(
        await prisma.icpReport.count({ where: { documentId: other } }),
        0,
      );
      // the document that holds the report is re-read with a reader that fails: its values stay and so does its READ state
      const holder = (
        await prisma.icpReport.findFirstOrThrow({
          where: { reportNumber: "341777" },
        })
      ).documentId!;
      const failed = await service.readDocument(aquariumA, holder, pdf, {
        now: NOW,
        lines: async () => {
          throw new Error("pdf broke");
        },
      });
      assert.equal(failed.status, "READ");
      assert.equal((await counts()).reports, 1);
    });

    it("the reader's limits hold: a stuck reader is TIMEOUT, more than twenty pages is TOO_LARGE", async () => {
      const stuck = await document("stuck");
      const slow = await service.readDocument(aquariumA, stuck, pdf, {
        now: NOW,
        timeoutMs: 30,
        lines: () => new Promise(() => undefined),
      });
      assert.deepEqual(
        [slow.status, slow.reasonCode],
        ["UNREADABLE", "TIMEOUT"],
      );
      const big = await document("big");
      const manyPages = await icpPdfFromLines(FAUNAMARIN_ICP_LINES, {
        rowsPerPage: 3,
      });
      const tooLarge = await service.readDocument(aquariumA, big, manyPages, {
        now: NOW,
      });
      assert.deepEqual(
        [tooLarge.status, tooLarge.reasonCode],
        ["UNREADABLE", "TOO_LARGE"],
      );
      const garbage = await document("garbage");
      const notPdf = await service.readDocument(
        aquariumA,
        garbage,
        Buffer.from("not a pdf at all"),
        { now: NOW },
      );
      assert.deepEqual(
        [notPdf.status, notPdf.reasonCode],
        ["UNREADABLE", "PDF_INVALID"],
      );
    });

    it("a spent request budget starts no reader (TIMEOUT), and a failing save is the document's recorded state, not silence", async () => {
      const spent = await document("spent");
      let started = false;
      const none = await service.readDocument(aquariumA, spent, pdf, {
        now: NOW,
        timeoutMs: 0,
        lines: async () => {
          started = true;
          return [];
        },
      });
      assert.deepEqual(
        [none.status, none.reasonCode, started],
        ["UNREADABLE", "TIMEOUT", false],
      );
      const unsaved = await document("unsaved");
      class FailingSave extends IcpReportRepository {
        override async persistRead(): Promise<never> {
          throw new Error("database is gone");
        }
      }
      const failing = new IcpReportService(new FailingSave());
      const summary = await failing.readDocument(aquariumA, unsaved, pdf, {
        now: NOW,
      });
      assert.deepEqual(
        [summary.status, summary.reasonCode],
        ["UNREADABLE", "STORE_UNAVAILABLE"],
      );
    });

    it("a SUPERSEDED document whose newer one is gone gets its values back by a re-read", async () => {
      const holder = (
        await prisma.icpReport.findFirstOrThrow({
          where: { reportNumber: "341777" },
        })
      ).documentId!;
      const older = await document("older");
      const newer = holder;
      // the report belongs to `newer`; the older document reads the same report again, so it takes the report and `newer` is superseded
      assert.equal((await read(aquariumA, older)).status, "READ");
      assert.equal(
        (
          await prisma.icpDocumentRead.findUniqueOrThrow({
            where: { documentId: newer },
          })
        ).status,
        "SUPERSEDED",
      );
      // the current document goes (as the unlink would do), and with it the report
      await prisma.$transaction((tx) => service.forget(tx, aquariumA, older));
      assert.equal((await counts()).reports, 0);
      assert.equal(
        (
          await prisma.icpDocumentRead.findUniqueOrThrow({
            where: { documentId: newer },
          })
        ).status,
        "SUPERSEDED",
      );
      // the superseded one is read again: the values are back, and it is READ
      const again = await read(aquariumA, newer);
      assert.equal(again.status, "READ");
      assert.equal((await counts()).reports, 1);
    });

    it("the delete takes the values and the read record with it, in the unlink transaction, also when another owner keeps the document", async () => {
      const repository = new OwnedDocumentsRepository();
      const forget =
        (aquariumId: string, documentId: string) =>
        (tx: Parameters<IcpReportService["forget"]>[0]) =>
          service.forget(tx, aquariumId, documentId);
      // 1) a document of two owners: the unlink leaves the document and must still remove the aquarium's values
      const shared = await document("shared", aquariumA);
      await prisma.documentLink.create({
        data: {
          documentId: shared,
          ownerType: "SUPPLIER",
          ownerId: `${PREFIX}S`,
          role: "OTHER",
        },
      });
      await prisma.icpReport.deleteMany({ where: { reportNumber: "341777" } });
      assert.equal((await read(aquariumA, shared)).status, "READ");
      const result = await repository.unlink(
        { ownerType: "AQUARIUM", ownerId: aquariumA },
        shared,
        {},
        forget(aquariumA, shared),
      );
      assert.equal(result.found && result.documentDeleted, false);
      assert.equal(await prisma.document.count({ where: { id: shared } }), 1);
      assert.deepEqual(
        [
          (await counts()).reports,
          await prisma.icpDocumentRead.count({ where: { documentId: shared } }),
        ],
        [0, 0],
      );
      // 2) a document of one owner: the document goes, and the values with it
      const single = await document("single", aquariumA);
      assert.equal((await read(aquariumA, single)).status, "READ");
      const gone = await repository.unlink(
        { ownerType: "AQUARIUM", ownerId: aquariumA },
        single,
        {},
        forget(aquariumA, single),
      );
      assert.equal(gone.found && gone.documentDeleted, true);
      assert.deepEqual(
        [
          (await counts()).reports,
          await prisma.icpDocumentRead.count({ where: { documentId: single } }),
        ],
        [0, 0],
      );
      // 3) a failing cleanup rolls the unlink back: the link is still there
      const kept = await document("kept", aquariumA);
      await assert.rejects(
        repository.unlink(
          { ownerType: "AQUARIUM", ownerId: aquariumA },
          kept,
          {},
          async () => {
            throw new Error("cleanup failed");
          },
        ),
        /cleanup failed/,
      );
      assert.equal(
        await prisma.documentLink.count({ where: { documentId: kept } }),
        1,
      );
    });

    it("the summaries tell, per document, the state and the report it produced", async () => {
      const readable = await document("summary", aquariumA);
      await read(aquariumA, readable);
      const map = await service.summaries(aquariumA, [
        readable,
        "no-such-document",
      ]);
      assert.deepEqual(
        [
          map.get(readable)?.status,
          map.get(readable)?.report?.reportNumber,
          map.has("no-such-document"),
        ],
        ["READ", "341777", false],
      );
    });
  },
);

/**
 * AN ORGANIC REPORT IN THE DATABASE (card d9f9761f). WHAT TURNS THIS RED: rows landing among the element results; a second read doubling
 * them; the measurement PDF's query taking the organic report for the aquarium's ICP report; the database accepting a value beside
 * "not detected".
 */
describe(
  "A szerves lelet az adatbazisban",
  { skip: gate.mode === "skip" },
  () => {
    const service = new IcpReportService(new IcpReportRepository());
    const aquariumId = `${PREFIX}ORG`;
    const report = {
      where: { laboratoryCode: "OCEAMO", reportNumber: "OMS000001" },
    };
    let documentId: string;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      if (gate.mode !== "run") return;
      await prisma.icpReport.deleteMany(report);
      documentId = (
        await prisma.document.create({
          data: {
            kind: "INCOMING",
            fileName: `${PREFIX}organic.pdf`,
            contentType: "application/pdf",
            sizeBytes: 1,
            sha256: "6".repeat(64),
            content: Uint8Array.from([6]),
            retentionClass: "HOST_LIFETIME",
          },
          select: { id: true },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await prisma.icpReport.deleteMany(report);
      await prisma.document.deleteMany({ where: { id: documentId } });
      nincsMaradek([
        {
          nev: "a suite szerves jelentese bent maradt",
          darab: await prisma.icpReport.count(report),
        },
      ]);
    });

    it("keeps its rows and screening apart from the elements, once, and out of the measurement PDF", async () => {
      const bytes = await screeningPdf();
      const read = () =>
        service.readDocument(aquariumId, documentId, bytes, {
          now: NOW,
          lines: async () => [...OCEAMO_ORGANIC_LINES],
        });
      assert.equal((await read()).status, "READ");
      assert.equal((await read()).status, "READ");

      const saved = await prisma.icpReport.findFirstOrThrow({
        ...report,
        include: {
          results: true,
          organicResults: true,
          screeningHits: true,
        },
      });
      assert.deepEqual(
        [saved.kind, saved.results.length, saved.screeningHits.length],
        ["ORGANIC", 0, 3],
      );
      // inside the range asked below, so an empty answer there is the kind filter and not the dates
      assert.equal(saved.sampledAt?.toISOString().slice(0, 10), "2026-11-02");
      const rows = saved.organicResults;
      assert.equal(new Set(rows.map((r) => r.name)).size, rows.length);
      assert.ok(rows.length > 100);

      assert.deepEqual(
        await new AquariumMeasurementsRepository().icpReportsIn(
          aquariumId,
          new Date("2026-10-30T00:00:00Z"),
          new Date("2026-11-05T00:00:00Z"),
        ),
        [],
      );
      // the fixture's one unmeasured row is counted, not stored
      assert.equal(saved.unmeasuredRows, 1);
      // an ideal is an amount or "not detected", never both
      await assert.rejects(
        prisma.icpOrganicResult.create({
          data: {
            reportId: saved.id,
            groupCode: "OTHER",
            name: "Invented double ideal",
            value: "1",
            unit: "µg/l",
            ideal: "1",
            idealNotDetected: true,
          },
        }),
      );
      await assert.rejects(
        prisma.icpOrganicResult.create({
          data: {
            reportId: saved.id,
            groupCode: "OTHER",
            name: "Invented contradiction",
            value: "1",
            notDetected: true,
            unit: "µg/l",
          },
        }),
      );
    });
  },
);
