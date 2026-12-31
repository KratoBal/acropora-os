import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { ConflictException, NotFoundException } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { CustomersRepository } from "../../customers/customers.repository.js";
import { AquariumsRepository } from "../aquariums.repository.js";
import { AquariumsService } from "../aquariums.service.js";
import { IcpLetterService } from "./icp-letter.service.js";
import type { IcpReadReport } from "./icp-reading.js";
import { IcpReportRepository } from "./icp-report.repository.js";
import { IcpReportsService } from "./icp-reports.service.js";

/**
 * THE LABORATORY'S LETTER AGAINST A REAL DATABASE (card d9f9761f). WHAT TURNS THIS RED:
 *   - the customer's name (the OS's record) reaching the model, or anything but the masked letter being sent;
 *   - a summary approved without a draft, or over a change made meanwhile;
 *   - reading the same report again losing an approved summary, or another letter keeping it.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "ICPLEVEL-";
const suffix = `${Date.now()}`;
const LETTER = "Thanks Invented Kft, your water is fine.";

const report = (letter: string | null): IcpReadReport => ({
  laboratoryCode: "OCEAMO",
  reportNumber: `${PREFIX}${suffix}`,
  sampleNumber: null,
  sampledAt: "2026-11-02",
  arrivedAt: "2026-11-12",
  results: [],
  organic: { rows: [], notMeasured: 0, screening: [], letter },
});

describe(
  "A labor levele az adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    const aquariums = new AquariumsService(
      new AquariumsRepository(),
      new CustomersRepository(),
    );
    const sent: string[] = [];
    const letters = new IcpLetterService(aquariums, {
      summarize: async (letter) => {
        sent.push(letter);
        return { text: "Összegzés\nMinden rendben.", model: "teszt-modell" };
      },
    });
    const reports = new IcpReportsService(aquariums);
    const writer = new IcpReportRepository();
    let user: AuthenticatedUser;
    let customerId = "";
    let aquariumId = "";
    let documentId = "";
    let reportId = "";

    const persist = (letter: string | null) =>
      writer.persistRead({
        aquariumId,
        documentId,
        report: report(letter),
        bytes: Uint8Array.from([1]),
      });
    const view = async () => (await reports.detail(reportId, user)).letter;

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
      const customer = await prisma.customer.create({
        data: {
          customerNumber: `${PREFIX}${suffix}`,
          type: "COMPANY",
          displayName: "Invented Kft",
        },
        select: { id: true },
      });
      customerId = customer.id;
      const aquarium = await prisma.aquarium.create({
        data: {
          aquariumNumber: `${PREFIX}${suffix}`,
          name: `${PREFIX}medence`,
          ownershipType: "OWN",
          customerId,
        },
        select: { id: true },
      });
      aquariumId = aquarium.id;
      const document = await prisma.document.create({
        data: {
          kind: "INCOMING",
          fileName: `${PREFIX}lelet.pdf`,
          contentType: "application/pdf",
          sizeBytes: 1,
          sha256: "8".repeat(64),
          content: Uint8Array.from([8]),
          retentionClass: "HOST_LIFETIME",
        },
        select: { id: true },
      });
      documentId = document.id;
      await persist(LETTER);
      reportId = (
        await prisma.icpReport.findUniqueOrThrow({
          where: { documentId },
          select: { id: true },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await prisma.icpReport.deleteMany({ where: { aquariumId } });
      await prisma.document.deleteMany({ where: { id: documentId } });
      await prisma.aquarium.deleteMany({ where: { id: aquariumId } });
      await prisma.customer.deleteMany({ where: { id: customerId } });
      await prisma.auditLog.deleteMany({ where: { userId: user.id } });
      await prisma.user.deleteMany({ where: { id: user.id } });
      nincsMaradek([
        {
          nev: "a suite levele bent maradt",
          darab: await prisma.icpLabLetter.count({ where: { reportId } }),
        },
        {
          nev: "a suite akváriuma bent maradt",
          darab: await prisma.aquarium.count({ where: { id: aquariumId } }),
        },
      ]);
    });

    it("asks a draft with the masked letter alone, and approves it", async () => {
      await assert.rejects(
        letters.approve(
          reportId,
          { expectedUpdatedAt: (await view())!.staff!.updatedAt },
          user,
        ),
        /Nincs vázlat/,
      );
      const drafted = await letters.request(reportId, user);
      assert.deepEqual(sent, ["Thanks [név], your water is fine."]);
      assert.equal(drafted.staff!.aiInput, sent[0]);
      assert.equal(drafted.approvedText, null);

      const stale = drafted.staff!.updatedAt;
      const edited = await letters.saveDraft(
        reportId,
        { text: "Összegzés\nJavítva.", expectedUpdatedAt: stale },
        user,
      );
      await assert.rejects(
        letters.approve(reportId, { expectedUpdatedAt: stale }, user),
        ConflictException,
      );
      const approved = await letters.approve(
        reportId,
        { expectedUpdatedAt: edited.staff!.updatedAt },
        user,
      );
      assert.equal(approved.approvedText, "Összegzés\nJavítva.");
      assert.equal(approved.approvedByName, user.displayName);
    });

    it("keeps the summary when the same letter is read again, and drops it with another one", async () => {
      await persist(LETTER);
      assert.equal((await view())!.approvedText, "Összegzés\nJavítva.");
      await persist("Another letter.");
      const changed = (await view())!;
      assert.deepEqual(
        [changed.original, changed.approvedText, changed.staff!.draftText],
        ["Another letter.", null, null],
      );
      await persist(null);
      assert.equal(await view(), null);
      await assert.rejects(letters.request(reportId, user), NotFoundException);
    });
  },
);
