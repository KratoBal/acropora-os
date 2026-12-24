import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { NotFoundException } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { CustomersRepository } from "../../customers/customers.repository.js";
import { AquariumsRepository } from "../aquariums.repository.js";
import { AquariumsService } from "../aquariums.service.js";
import type { IcpParsedReport } from "./icp-lab-adapter.js";
import type { IcpReadReport } from "./icp-reading.js";
import { IcpReportRepository } from "./icp-report.repository.js";
import { IcpReportsService } from "./icp-reports.service.js";

/**
 * THE ICP MENU AGAINST A REAL DATABASE (task os-icp-faunamarin, card 8c0f2138). WHAT TURNS THIS RED:
 *   - a private ReefClub aquarium's reading showing in the list or opening by id (the aquarium's own visibility must hold), or a
 *     shared one showing WITHOUT the INTERNAL_READ log entry of the aquarium list and detail;
 *   - a failed reading missing from the list (the failure must show where the staff looks), or shown without its reason code;
 *   - a value marked wrongly against the laboratory's limits (below / within / above), a "not detected" row or a reverse-osmosis
 *     row given a verdict, or a not-detected value read as a number;
 *   - a missing report and a hidden one answering differently (one 404 for both), or the list's search, status and aquarium filters
 *     and its paging not narrowing what they say.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "ICPMENU-";
const suffix = `${Date.now()}`;

const row = (
  elementCode: string,
  value: string | null,
  extra: Partial<IcpParsedReport["results"][number]> = {},
): IcpParsedReport["results"][number] => ({
  sampleKind: "TANK",
  elementCode,
  value,
  notDetected: value === null,
  unit: "mg/l",
  minimum: null,
  maximum: null,
  target: null,
  ...extra,
});

function report(
  reportNumber: string,
  sampleNumber: string,
  sampledAt: string,
): IcpReadReport {
  return {
    laboratoryCode: "FAUNAMARIN",
    reportNumber,
    sampleNumber,
    sampledAt,
    arrivedAt: sampledAt,
    results: [
      row("Mg", "1100", { minimum: "1200", target: "1350", maximum: "1450" }),
      row("Ca", "420", { minimum: "400", target: "425", maximum: "440" }),
      row("K", "450", { minimum: "380", target: "395", maximum: "420" }),
      row("Co", null, { unit: "µg/l", maximum: "1.9" }),
      row("Na", "9000"),
      row("Mn", "5", { minimum: "5", maximum: "9" }),
      row("Na", "1.9", { sampleKind: "RO_WATER", minimum: "1", maximum: "3" }),
    ],
  };
}

describe("Az ICP menü az adatbázison", { skip: gate.mode === "skip" }, () => {
  const aquariumsService = new AquariumsService(
    new AquariumsRepository(),
    new CustomersRepository(),
  );
  const service = new IcpReportsService(aquariumsService);
  const writer = new IcpReportRepository();
  const created = {
    aquariums: [] as string[],
    documents: [] as string[],
    accounts: [] as string[],
  };
  let user: AuthenticatedUser;
  let internalId = "";
  let otherId = "";
  let privateId = "";
  let sharedId = "";

  async function document(name: string): Promise<string> {
    const doc = await prisma.document.create({
      data: {
        kind: "INCOMING",
        fileName: `${PREFIX}${name}.pdf`,
        contentType: "application/pdf",
        sizeBytes: 1,
        sha256: "7".repeat(64),
        content: Uint8Array.from([7]),
        retentionClass: "HOST_LIFETIME",
      },
      select: { id: true },
    });
    created.documents.push(doc.id);
    return doc.id;
  }

  async function aquarium(
    name: string,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const row = await prisma.aquarium.create({
      data: {
        aquariumNumber: `${PREFIX}${suffix}-${created.aquariums.length}`,
        name: `${PREFIX}${name}`,
        ownershipType: "OWN",
        ...extra,
      },
      select: { id: true },
    });
    created.aquariums.push(row.id);
    return row.id;
  }

  async function read(aquariumId: string, parsed: IcpReadReport) {
    const documentId = await document(parsed.reportNumber);
    await writer.persistRead({
      aquariumId,
      documentId,
      report: parsed,
      bytes: Uint8Array.from([1]),
    });
    return documentId;
  }

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    if (gate.mode !== "run") return;
    const actor = await prisma.user.create({
      data: {
        email: `${PREFIX.toLowerCase()}${suffix}@example.invalid`,
        displayName: `${PREFIX} kolléga`,
        role: "OWNER",
      },
      select: { id: true, email: true, displayName: true },
    });
    user = { ...actor, role: "OWNER", customerId: null, supplierId: null };
    const account = await prisma.reefClubAccount.create({
      data: {
        email: `${PREFIX.toLowerCase()}${suffix}@example.invalid`,
        passwordHash: "x",
        emailVerifiedAt: new Date(),
        consentVersion: "teszt-1",
        consentAt: new Date(),
      },
      select: { id: true },
    });
    created.accounts.push(account.id);
    internalId = await aquarium("belső");
    otherId = await aquarium("másik");
    privateId = await aquarium("privát", { ownerAccountId: account.id });
    sharedId = await aquarium("megosztott", {
      ownerAccountId: account.id,
      sharedWithShopAt: new Date(),
      shareConsentVersion: "teszt-1",
    });
  });

  after(async () => {
    if (gate.mode !== "run") return;
    await prisma.aquariumShareEvent.deleteMany({
      where: { aquariumId: { in: created.aquariums } },
    });
    await prisma.icpReport.deleteMany({
      where: { aquariumId: { in: created.aquariums } },
    });
    await prisma.document.deleteMany({
      where: { id: { in: created.documents } },
    });
    await prisma.aquarium.deleteMany({
      where: { id: { in: created.aquariums } },
    });
    await prisma.reefClubAccount.deleteMany({
      where: { id: { in: created.accounts } },
    });
    await prisma.user.deleteMany({ where: { id: user.id } });
    nincsMaradek([
      {
        nev: "a suite akváriuma bent maradt",
        darab: await prisma.aquarium.count({
          where: { id: { in: created.aquariums } },
        }),
      },
      {
        nev: "a suite jelentése bent maradt",
        darab: await prisma.icpReport.count({
          where: { aquariumId: { in: created.aquariums } },
        }),
      },
      {
        nev: "a suite dokumentuma bent maradt",
        darab: await prisma.document.count({
          where: { id: { in: created.documents } },
        }),
      },
    ]);
  });

  const query = (extra: Record<string, unknown> = {}) => ({
    page: 1,
    pageSize: 25,
    ...extra,
  });
  const mine = (items: { aquariumName: string }[]) =>
    items.filter((i) => i.aquariumName.startsWith(PREFIX));

  it("lists a reading with its aquarium, laboratory, numbers and sampling day, and a failed one with its reason", async () => {
    await read(internalId, report("90001", "S-90001", "2026-11-02"));
    const failedDocument = await document("failed");
    await prisma.icpDocumentRead.create({
      data: {
        documentId: failedDocument,
        aquariumId: internalId,
        status: "UNREADABLE",
        reasonCode: "UNKNOWN_LAB",
      },
    });
    const { items } = await service.list(
      query({ aquariumId: internalId }),
      user,
    );
    assert.equal(items.length, 2);
    const ok = items.find((i) => i.status === "READ")!;
    assert.deepEqual(
      [
        ok.aquariumName,
        ok.laboratoryCode,
        ok.reportNumber,
        ok.sampleNumber,
        ok.sampledAt,
        ok.reasonCode,
        ok.reefClubShared,
      ],
      [
        `${PREFIX}belső`,
        "FAUNAMARIN",
        "90001",
        "S-90001",
        "2026-11-02",
        null,
        false,
      ],
    );
    assert.ok(ok.reportId);
    const failed = items.find((i) => i.status === "UNREADABLE")!;
    assert.deepEqual(
      [
        failed.reasonCode,
        failed.reportId,
        failed.reportNumber,
        failed.documentName,
      ],
      ["UNKNOWN_LAB", null, null, `${PREFIX}failed.pdf`],
    );
    // the newest sampling day first; a reading without a report (no sampling day) last
    assert.deepEqual(
      items.map((i) => i.status),
      ["READ", "UNREADABLE"],
    );
  });

  it("a private ReefClub aquarium's readings never show, a shared one's show and are logged for the colleague", async () => {
    await read(privateId, report("90002", "S-90002", "2026-11-03"));
    await read(sharedId, report("90003", "S-90003", "2026-11-04"));
    const { items } = await service.list(query({ search: PREFIX }), user);
    const names = mine(items).map((i) => i.aquariumName);
    assert.ok(!names.includes(`${PREFIX}privát`), "private shows");
    const shared = items.find((i) => i.aquariumId === sharedId);
    assert.ok(shared, "shared missing");
    assert.equal(shared.reefClubShared, true);
    const events = await prisma.aquariumShareEvent.findMany({
      where: { aquariumId: sharedId, userId: user.id },
      select: { kind: true, purpose: true },
    });
    assert.deepEqual(events, [{ kind: "INTERNAL_READ", purpose: "ICP lista" }]);
  });

  it("opens a report with its rows marked against the laboratory's limits; not-detected and reverse-osmosis rows get no verdict", async () => {
    const { items } = await service.list(
      query({ aquariumId: internalId }),
      user,
    );
    const detail = await service.detail(
      items.find((i) => i.reportId)!.reportId!,
      user,
    );
    assert.deepEqual(
      [
        detail.aquariumName,
        detail.reportNumber,
        detail.sampledAt,
        detail.documentName,
      ],
      [`${PREFIX}belső`, "90001", "2026-11-02", `${PREFIX}90001.pdf`],
    );
    const tank = (code: string) =>
      detail.results.find(
        (r) => r.sampleKind === "TANK" && r.elementCode === code,
      )!;
    assert.equal(tank("Mg").position, "BELOW"); // 1100 < 1200
    assert.equal(tank("Ca").position, "WITHIN"); // 400 <= 420 <= 440
    assert.equal(tank("K").position, "ABOVE"); // 450 > 420
    assert.equal(tank("Mn").position, "WITHIN"); // the limit itself is within
    assert.equal(tank("Na").position, null); // no limit: no verdict
    const co = tank("Co");
    assert.deepEqual(
      [co.value, co.notDetected, co.position, co.maximum, co.unit],
      [null, true, null, 1.9, "µg/l"],
    );
    const ro = detail.results.find((r) => r.sampleKind === "RO_WATER")!;
    assert.deepEqual(
      [ro.elementCode, ro.value, ro.position],
      ["Na", 1.9, null],
    );
    assert.equal(detail.results.length, 7);
  });

  it("a missing report and the report of an aquarium the caller may not read answer with the same 404; a shared one opens and is logged", async () => {
    const hiddenReport = await prisma.icpReport.findFirstOrThrow({
      where: { aquariumId: privateId },
      select: { id: true },
    });
    const sharedReport = await prisma.icpReport.findFirstOrThrow({
      where: { aquariumId: sharedId },
      select: { id: true },
    });
    const messages: string[] = [];
    for (const id of [hiddenReport.id, "no-such-report"])
      await assert.rejects(service.detail(id, user), (error) => {
        assert.ok(error instanceof NotFoundException);
        messages.push(error.message);
        return true;
      });
    assert.equal(messages[0], messages[1]);
    const before = await prisma.aquariumShareEvent.count({
      where: { aquariumId: sharedId, purpose: "ICP jelentés" },
    });
    assert.equal(
      (await service.detail(sharedReport.id, user)).reefClubShared,
      true,
    );
    assert.equal(
      await prisma.aquariumShareEvent.count({
        where: { aquariumId: sharedId, purpose: "ICP jelentés" },
      }),
      before + 1,
    );
  });

  it("searching a private ReefClub aquarium's analysis number or sample number finds nothing and counts nothing", async () => {
    // the private report exists (90002 / S-90002): the search must not be a way around the aquarium's visibility
    assert.ok(
      await prisma.icpReport.findFirst({
        where: { aquariumId: privateId, reportNumber: "90002" },
      }),
    );
    for (const search of ["90002", "S-90002", "s-9000"]) {
      const result = await service.list(query({ search }), user);
      assert.equal(
        result.items.some((i) => i.aquariumId === privateId),
        false,
        search,
      );
      assert.equal(
        result.items.some((i) => i.reportNumber === "90002"),
        false,
        search,
      );
    }
    const exact = await service.list(query({ search: "90002" }), user);
    assert.deepEqual([exact.items.length, exact.pagination.totalItems], [0, 0]);
    // asking for the private aquarium by id is no way in either
    const byId = await service.list(query({ aquariumId: privateId }), user);
    assert.deepEqual([byId.items.length, byId.pagination.totalItems], [0, 0]);
  });

  it("the search, the status and the aquarium filters narrow the list, and the paging counts", async () => {
    await read(otherId, report("90004", "S-90004", "2026-10-01"));
    const all = await service.list(query({ search: PREFIX }), user);
    assert.ok(
      all.pagination.totalItems >= 4,
      String(all.pagination.totalItems),
    );
    const byNumber = await service.list(query({ search: "90004" }), user);
    assert.deepEqual(
      byNumber.items.map((i) => i.reportNumber),
      ["90004"],
    );
    const bySample = await service.list(query({ search: "s-90001" }), user);
    assert.deepEqual(
      bySample.items.map((i) => i.reportNumber),
      ["90001"],
    );
    const byName = await service.list(
      query({ search: `${PREFIX}másik` }),
      user,
    );
    assert.deepEqual(
      byName.items.map((i) => i.aquariumId),
      [otherId],
    );
    const unreadable = await service.list(
      query({ aquariumId: internalId, status: "UNREADABLE" }),
      user,
    );
    assert.deepEqual(
      unreadable.items.map((i) => i.reasonCode),
      ["UNKNOWN_LAB"],
    );
    const nothing = await service.list(
      query({ search: "no-such-text-at-all" }),
      user,
    );
    assert.deepEqual(
      [nothing.items.length, nothing.pagination.totalItems],
      [0, 0],
    );
    const paged = await service.list(
      { page: 2, pageSize: 10, search: PREFIX },
      user,
    );
    assert.equal(paged.pagination.page, 2);
    assert.equal(
      paged.pagination.totalPages,
      Math.max(1, Math.ceil(all.pagination.totalItems / 10)),
    );
  });

  it("an organic report comes with its rows and screening, and each of the two sorts of one sampling names the other", async () => {
    const aquariumId = await aquarium("szerves");
    await read(aquariumId, report("91001", "S-91001", "2026-09-01"));
    await read(aquariumId, {
      ...report("91002", "S-91002", "2026-09-01"),
      results: [],
      organic: {
        rows: [
          {
            groupCode: "AMINO_ACIDS",
            name: "Invented acid",
            value: null,
            notDetected: true,
            unit: "µg/l",
            ideal: "0.70",
            idealNotDetected: false,
            labRating: "RED",
          },
        ],
        notMeasured: 2,
        screening: [
          { name: "Invented substance", category: null, signal: "1643108" },
        ],
      },
    });
    // the same sampling day in another aquarium is not a companion, and neither is a later report of another day
    await read(otherId, report("91003", "S-91003", "2026-09-01"));
    await read(aquariumId, report("91004", "S-91004", "2026-09-02"));

    const listed = await service.list(query({ aquariumId }), user);
    const idOf = (number: string) =>
      listed.items.find((i) => i.reportNumber === number)!.reportId!;
    assert.deepEqual(listed.items.map((i) => [i.reportNumber, i.kind]).sort(), [
      ["91001", "INORGANIC"],
      ["91002", "ORGANIC"],
      ["91004", "INORGANIC"],
    ]);

    const organic = await service.detail(idOf("91002"), user);
    assert.deepEqual(
      [organic.kind, organic.results, organic.companionReportId],
      ["ORGANIC", [], idOf("91001")],
    );
    assert.deepEqual(organic.organicResults, [
      {
        groupCode: "AMINO_ACIDS",
        name: "Invented acid",
        value: null,
        notDetected: true,
        unit: "µg/l",
        ideal: 0.7,
        idealNotDetected: false,
        labRating: "RED",
      },
    ]);
    assert.equal(organic.unmeasuredRows, 2);
    assert.deepEqual(organic.screeningHits, [
      { name: "Invented substance", category: null, signal: 1643108 },
    ]);
    const inorganic = await service.detail(idOf("91001"), user);
    assert.deepEqual(
      [inorganic.kind, inorganic.companionReportId, inorganic.organicResults],
      ["INORGANIC", idOf("91002"), []],
    );
  });
});
