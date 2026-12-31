import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { AquariumMeasurementsRepository } from "../aquarium-measurements.repository.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";

/**
 * THE ICP TABLES, ON A REAL DATABASE (task os-icp-faunamarin, slice 1). WHAT TURNS THIS RED, in the database and nowhere else:
 *   - a result that is neither a value nor "not detected", or both, getting in (`IcpResult_value_or_not_detected`);
 *   - the same analysis number twice in one laboratory, or refused in two laboratories (it is unique PER laboratory);
 *   - the same element refused in the tank and in the reverse-osmosis water of one report (the kind is part of the identity), or twice
 *     in one kind;
 *   - a deleted document leaving its report, results or read record behind (the document's deletion takes them with it);
 *   - a deleted report taking the document's read record with it (the record keeps the document's story: it only loses the link).
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "ICPINT-";

describe("Az ICP tablak", { skip: gate.mode === "skip" }, () => {
  const created: string[] = [];
  const documentIds: string[] = [];

  async function document(name: string): Promise<string> {
    const row = await prisma.document.create({
      data: {
        kind: "INCOMING",
        fileName: `${PREFIX}${name}.pdf`,
        contentType: "application/pdf",
        sizeBytes: 1,
        sha256: "7".repeat(64),
        content: Uint8Array.from([7]),
      },
      select: { id: true },
    });
    documentIds.push(row.id);
    return row.id;
  }

  async function report(
    number: string,
    laboratoryCode = "LAB-A",
    documentId?: string,
  ) {
    const row = await prisma.icpReport.create({
      data: {
        reportNumber: `${PREFIX}${number}`,
        laboratoryCode,
        ...(documentId ? { documentId } : {}),
      },
      select: { id: true },
    });
    created.push(row.id);
    return row.id;
  }

  const rejects = async (work: () => Promise<unknown>, needle: RegExp) =>
    assert.rejects(work, (error: Error) => needle.test(error.message));

  before(() => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
  });

  after(async () => {
    if (gate.mode !== "run") return;
    await prisma.icpReport.deleteMany({
      where: { reportNumber: { startsWith: PREFIX } },
    });
    await prisma.document.deleteMany({
      where: { fileName: { startsWith: PREFIX } },
    });
    nincsMaradek([
      {
        nev: "a suite ICP jelentese bent maradt",
        darab: await prisma.icpReport.count({
          where: { reportNumber: { startsWith: PREFIX } },
        }),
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

  it("a result is a value or 'not detected', never neither and never both", async () => {
    const reportId = await report("CHECK");
    const base = { reportId, unit: "mg/l" };
    await rejects(
      () =>
        prisma.icpResult.create({
          data: { ...base, elementCode: "Na", value: null, notDetected: false },
        }),
      /IcpResult_value_or_not_detected/,
    );
    await rejects(
      () =>
        prisma.icpResult.create({
          data: { ...base, elementCode: "Mg", value: "1", notDetected: true },
        }),
      /IcpResult_value_or_not_detected/,
    );
    await prisma.icpResult.create({
      data: { ...base, elementCode: "Ca", value: "412", notDetected: false },
    });
    await prisma.icpResult.create({
      data: { ...base, elementCode: "Pb", value: null, notDetected: true },
    });
    const kept = await prisma.icpResult.findMany({
      where: { reportId },
      orderBy: { elementCode: "asc" },
    });
    assert.deepEqual(
      kept.map((r) => [
        r.elementCode,
        r.value === null ? null : r.value.toString(),
        r.notDetected,
      ]),
      [
        ["Ca", "412", false],
        ["Pb", null, true],
      ],
    );
  });

  it("an analysis number is unique per laboratory, not globally", async () => {
    await report("UNIQUE", "LAB-A");
    await report("UNIQUE", "LAB-B");
    await rejects(
      () => report("UNIQUE", "LAB-A"),
      /Unique constraint|laboratoryCode/,
    );
  });

  it("the same element lives in the tank and in the reverse-osmosis water of one report, but once in each", async () => {
    const reportId = await report("KIND");
    const base = {
      reportId,
      elementCode: "Na",
      unit: "mg/l",
      value: "1",
      notDetected: false,
    };
    await prisma.icpResult.create({ data: { ...base, sampleKind: "TANK" } });
    await prisma.icpResult.create({
      data: { ...base, sampleKind: "RO_WATER" },
    });
    await rejects(
      () => prisma.icpResult.create({ data: { ...base, sampleKind: "TANK" } }),
      /Unique constraint/,
    );
    await rejects(
      () =>
        prisma.icpResult.create({ data: { ...base, sampleKind: "RO_WATER" } }),
      /Unique constraint/,
    );
  });

  it("a deleted document takes its report, the results and the read record with it", async () => {
    const documentId = await document("cascade");
    const reportId = await report("CASCADE", "LAB-A", documentId);
    await prisma.icpResult.create({
      data: { reportId, elementCode: "Ca", unit: "mg/l", value: "400" },
    });
    await prisma.icpDocumentRead.create({
      data: { documentId, aquariumId: `${PREFIX}aq`, status: "READ", reportId },
    });
    await prisma.document.delete({ where: { id: documentId } });
    assert.deepEqual(
      [
        await prisma.icpReport.count({ where: { id: reportId } }),
        await prisma.icpResult.count({ where: { reportId } }),
        await prisma.icpDocumentRead.count({ where: { documentId } }),
      ],
      [0, 0, 0],
    );
  });

  it("a deleted report keeps the document's read record, and only loses the link", async () => {
    const documentId = await document("setnull");
    const reportId = await report("SETNULL", "LAB-A", documentId);
    await prisma.icpDocumentRead.create({
      data: { documentId, aquariumId: `${PREFIX}aq`, status: "READ", reportId },
    });
    await prisma.icpReport.delete({ where: { id: reportId } });
    const read = await prisma.icpDocumentRead.findUnique({
      where: { documentId },
    });
    assert.deepEqual([read?.status, read?.reportId], ["READ", null]);
  });

  /*
    THE MEASUREMENT REPORT'S READER (`icpReportsIn`) GIVES THE TANK'S ROWS ONLY, and a not-detected row as null: the reverse-osmosis sample
    shares the element codes and must not appear next to the tank's values. MI PIROSÍT: ha a TANK-szűrés kiesik, vagy a n.d. sor értéke nulla.
  */
  it("the report reader returns the tank's results only, and a not-detected one as null", async () => {
    const aquariumId = `${PREFIX}aq-reader`;
    const reportId = await report("READER");
    await prisma.icpReport.update({
      where: { id: reportId },
      data: { aquariumId, sampledAt: new Date("2026-11-20T00:00:00Z") },
    });
    const base = { reportId, unit: "mg/l" };
    await prisma.icpResult.createMany({
      data: [
        { ...base, elementCode: "Na", value: "10874", sampleKind: "TANK" },
        { ...base, elementCode: "Na", value: "1.9", sampleKind: "RO_WATER" },
        {
          ...base,
          elementCode: "Pb",
          value: null,
          notDetected: true,
          sampleKind: "TANK",
        },
      ],
    });
    const found = await new AquariumMeasurementsRepository().icpReportsIn(
      aquariumId,
      new Date("2026-11-10T00:00:00Z"),
      new Date("2026-12-01T00:00:00Z"),
    );
    assert.equal(found.length, 1);
    assert.deepEqual(
      found[0]!.results.map((r) => [
        r.elementCode,
        r.value === null ? null : r.value.toString(),
      ]),
      [
        ["Na", "10874"],
        ["Pb", null],
      ],
    );
  });

  it("a document holds at most one report", async () => {
    const documentId = await document("one");
    await report("ONE-A", "LAB-A", documentId);
    await rejects(
      () => report("ONE-B", "LAB-A", documentId),
      /Unique constraint|documentId/,
    );
  });
});
