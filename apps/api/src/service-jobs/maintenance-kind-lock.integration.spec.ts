import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { nincsMaradek } from "../common/takaritas-leltar.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { advanceAssetMaintenance } from "../service-assets/asset-maintenance-advance.js";
import type { WorksheetContentDto } from "../worksheets/dto/worksheet.dto.js";
import { normalizeWorksheetContent } from "../worksheets/worksheet-content.js";
import { WorksheetsRepository } from "../worksheets/worksheets.repository.js";
import { ServiceJobsRepository } from "./service-jobs.repository.js";

/**
 * A FAJTA ÁTÁLLÍTÁSA ÉS A MUNKALAP ALÁÍRÁSA EGY LAP SORÁN ZÁRODIK (barracuda, #3086; acrobot 64045). Valódi adatbázis kell: a verseny két egyidejű tranzakció a `ServiceJob` soron.
 * Az aláírás tranzakciója (a léptetésig, a COMMIT-ot visszatartva) zárolja a sort; a fajta-átállítás ekkor INDÍT, és a zárra vár. Az aláírás zárása után az átállítás már LÁTJA az elfogadott
 * aláírást, tehát elutasít, és a lap fajtája nem változik.
 * MI PIROSÍT: ha az átállítás nem vár a zárra (a `FOR UPDATE` a tárolóból vagy a léptetésből elmarad): ilyenkor a visszatartott aláírást még nem látja, átírja a fajtát, és "OK"-t ad "SIGNED" helyett.
 */
const gate = integrationDatabaseGate(process.env);

const suffix = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
const PREFIX = `ITKLOCK${suffix}`;
let customerId = "";
let departmentId = "";
let actorUserId = "";

async function removeLeftovers() {
  await prisma.worksheet.deleteMany({
    where: { customer: { customerNumber: { startsWith: PREFIX } } },
  });
  await prisma.serviceJob.deleteMany({
    where: { jobNumber: { startsWith: PREFIX } },
  });
  await prisma.asset.deleteMany({
    where: { assetNumber: { startsWith: PREFIX } },
  });
  await prisma.worksheetDepartment.deleteMany({
    where: { customer: { customerNumber: { startsWith: PREFIX } } },
  });
  await prisma.user.deleteMany({
    where: { email: { startsWith: `${PREFIX.toLowerCase()}@` } },
  });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
}

describe(
  "a fajta átállítása és az aláírás egy lap során zárodik",
  { skip: gate.mode === "skip" },
  () => {
    const jobs = new ServiceJobsRepository();
    const worksheets = new WorksheetsRepository();
    let sequence = 0;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      customerId = (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}-A`,
            type: "COMPANY",
            displayName: `${PREFIX} Partner`,
          },
        })
      ).id;
      departmentId = (
        await prisma.worksheetDepartment.create({
          data: { customerId, code: "D", name: "Helyszín" },
        })
      ).id;
      actorUserId = (
        await prisma.user.create({
          data: {
            email: `${PREFIX.toLowerCase()}@example.test`,
            displayName: "Zár teszt",
            role: "SERVICE",
            isActive: true,
          },
        })
      ).id;
    });

    after(async () => {
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "a suite lapjai bent maradtak a takarítás után",
          darab: await prisma.serviceJob.count({
            where: { jobNumber: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite ügyfele bent maradt a takarítás után",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: PREFIX } },
          }),
        },
      ]);
      await prisma.$disconnect();
    });

    /** Egy megelőző karbantartási lap egy eszközzel és egy lezárt munkalappal. */
    async function fixture() {
      sequence += 1;
      const asset = await prisma.asset.create({
        data: {
          assetNumber: `${PREFIX}-A${sequence}`,
          name: "Eszköz",
          customerId,
          departmentId,
          preventiveIntervalMonths: 1,
        },
      });
      const job = await prisma.serviceJob.create({
        data: {
          jobNumber: `${PREFIX}-J${sequence}`,
          title: "Havi karbantartás",
          kind: "MAINTENANCE",
          maintenanceKind: "PREVENTIVE",
          customerId,
          departmentId,
          assets: { create: { assetId: asset.id } },
        },
        select: { id: true },
      });
      const worksheetId = await worksheets.createDraft({
        customerId,
        departmentId,
        content: normalizeWorksheetContent({
          subject: "Szűrőtisztítás",
          lines: [
            {
              description: "Szűrőtisztítás",
              quantity: 1,
              unit: "db",
              unitNet: 1000,
              vatRatePercent: 27,
            },
          ],
        } as WorksheetContentDto),
        actorUserId,
        serviceJobId: job.id,
      });
      await worksheets.close(worksheetId, actorUserId, new Date());
      const version = await prisma.worksheetVersion.findFirstOrThrow({
        where: { worksheetId },
        orderBy: { version: "desc" },
        select: { id: true },
      });
      return { asset, jobId: job.id, worksheetId, versionId: version.id };
    }

    const kindOf = async (jobId: string) =>
      (
        await prisma.serviceJob.findUniqueOrThrow({
          where: { id: jobId },
          select: { maintenanceKind: true },
        })
      ).maintenanceKind;

    it("a visszatartott aláírás zárán az átállítás vár, utána elutasít, és a fajta nem változik", async () => {
      const { jobId, worksheetId, versionId } = await fixture();
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const lockedPromise = new Promise<void>((resolve) => (locked = resolve));

      // az aláírás tranzakciója: az aláírás sora és a léptetés (a lap sorának zárjával), a COMMIT visszatartva
      const signing = prisma.$transaction(
        async (transaction) => {
          await transaction.worksheetVersionSignature.create({
            data: {
              worksheetVersionId: versionId,
              decision: "ACCEPTED",
              signerName: "Gondnok Gábor",
              signedAt: new Date(),
            },
          });
          await advanceAssetMaintenance(transaction, {
            worksheetId,
            jobIds: [jobId],
            signedAt: new Date(),
          });
          locked();
          await released;
        },
        { timeout: 30_000, maxWait: 30_000 },
      );
      await lockedPromise;

      // az átállítás INDUL, és a zárra vár: addig nem térhet vissza
      const pending = jobs.setMaintenanceKind({
        serviceJobId: jobId,
        maintenanceKind: "GENERAL",
        note: "teszt",
        actorUserId,
      });
      const earlyResult = await Promise.race([
        pending.then(() => "settled"),
        new Promise<string>((resolve) =>
          setTimeout(() => resolve("blocked"), 1500),
        ),
      ]);
      assert.equal(earlyResult, "blocked");

      release();
      await signing;
      assert.equal(await pending, "SIGNED");
      assert.equal(await kindOf(jobId), "PREVENTIVE");
    });

    it("aláírás nélkül az átállítás megy, és a naplósor megvan; rögzített lépés mellett nem", async () => {
      const { jobId } = await fixture();
      assert.equal(
        await jobs.setMaintenanceKind({
          serviceJobId: jobId,
          maintenanceKind: "GENERAL",
          note: "megelőző → általános",
          actorUserId,
        }),
        "OK",
      );
      assert.equal(await kindOf(jobId), "GENERAL");
      const events = await prisma.serviceJobEvent.count({
        where: { serviceJobId: jobId, kind: "FIELDS_EDITED" },
      });
      assert.equal(events, 1);

      // az általános lapon rögzített lépés után a fajta nem vehető el
      await prisma.serviceJob.update({
        where: { id: jobId },
        data: { removedAt: new Date() },
      });
      assert.equal(
        await jobs.setMaintenanceKind({
          serviceJobId: jobId,
          maintenanceKind: "PREVENTIVE",
          note: "vissza",
          actorUserId,
        }),
        "STEPS_RECORDED",
      );
      assert.equal(await kindOf(jobId), "GENERAL");
    });

    it("a lépés-rögzítés a fajtaváltás zárán vár, és az átállított lapra nem ír: NOT_GENERAL, nem NOT_FOUND", async () => {
      const { jobId } = await fixture();
      await prisma.serviceJob.update({
        where: { id: jobId },
        data: { maintenanceKind: "GENERAL" },
      });
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const lockedPromise = new Promise<void>((resolve) => (locked = resolve));

      // a fajtaváltás tranzakciója: zárolja a sort és átírja a fajtát, a COMMIT visszatartva
      const switching = prisma.$transaction(
        async (transaction) => {
          await transaction.$queryRaw`SELECT "id" FROM "ServiceJob" WHERE "id" = ${jobId} FOR UPDATE`;
          await transaction.serviceJob.update({
            where: { id: jobId },
            data: { maintenanceKind: "PREVENTIVE" },
          });
          locked();
          await released;
        },
        { timeout: 30_000, maxWait: 30_000 },
      );
      await lockedPromise;

      const pending = jobs.setMaintenanceSteps({
        serviceJobId: jobId,
        data: { removedAt: new Date() },
        note: "kiszerelve",
        actorUserId,
      });
      const earlyResult = await Promise.race([
        pending.then(() => "settled"),
        new Promise<string>((resolve) =>
          setTimeout(() => resolve("blocked"), 1500),
        ),
      ]);
      assert.equal(earlyResult, "blocked");

      release();
      await switching;
      assert.equal(await pending, "NOT_GENERAL");
      const state = await jobs.maintenanceStepState(jobId);
      assert.equal(state?.steps.REMOVED, null);
    });

    it("az általános lapra a lépés ír, és a naplósor megvan; a hibajegy NOT_FOUND", async () => {
      const { jobId } = await fixture();
      await prisma.serviceJob.update({
        where: { id: jobId },
        data: { maintenanceKind: "GENERAL" },
      });
      assert.equal(
        await jobs.setMaintenanceSteps({
          serviceJobId: jobId,
          data: { removedAt: new Date() },
          note: "kiszerelve",
          actorUserId,
        }),
        "OK",
      );
      assert.equal(
        await prisma.serviceJobEvent.count({
          where: { serviceJobId: jobId, kind: "FIELDS_EDITED" },
        }),
        1,
      );
      sequence += 1;
      const ticket = await prisma.serviceJob.create({
        data: {
          jobNumber: `${PREFIX}-S${sequence}`,
          title: "Hibajegy",
          kind: "REPAIR",
          customerId,
          departmentId,
        },
        select: { id: true },
      });
      assert.equal(
        await jobs.setMaintenanceSteps({
          serviceJobId: ticket.id,
          data: { removedAt: new Date() },
          note: "kiszerelve",
          actorUserId,
        }),
        "NOT_FOUND",
      );
    });

    it("az elutasított aláírás nem akadályozza az átállítást, a nem karbantartási lap nem található", async () => {
      const { jobId, versionId } = await fixture();
      await prisma.worksheetVersionSignature.create({
        data: {
          worksheetVersionId: versionId,
          decision: "REJECTED",
          signerName: "Gondnok Gábor",
          signedAt: new Date(),
        },
      });
      assert.equal(
        await jobs.setMaintenanceKind({
          serviceJobId: jobId,
          maintenanceKind: "GENERAL",
          note: "teszt",
          actorUserId,
        }),
        "OK",
      );
      sequence += 1;
      const ticket = await prisma.serviceJob.create({
        data: {
          jobNumber: `${PREFIX}-T${sequence}`,
          title: "Hibajegy",
          kind: "REPAIR",
          customerId,
          departmentId,
        },
        select: { id: true },
      });
      assert.equal(
        await jobs.setMaintenanceKind({
          serviceJobId: ticket.id,
          maintenanceKind: "GENERAL",
          note: "teszt",
          actorUserId,
        }),
        "NOT_FOUND",
      );
    });
  },
);
