import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { ServiceJobDeleteRepository } from "../service-jobs/service-job-delete.repository.js";
import { serviceJobDeleteRefusal } from "../service-jobs/service-job-delete.rules.js";
import { ServiceJobDocumentsRepository } from "../service-jobs/service-job-documents.repository.js";
import { WorksheetDeleteRepository } from "../worksheets/worksheet-delete.repository.js";
import { worksheetDeleteRefusal } from "../worksheets/worksheet-delete.rules.js";
import {
  DocumentRetainedException,
  RETENTION_OVERRIDE_ACTION,
} from "./document-retention-guard.js";

/**
 * THE RETENTION GUARD ON HOST DELETION AND ON DOCUMENT-ROW DELETION, ON A REAL DATABASE (task t-20261204-dokumodell-leltar; barracuda's
 * check of 2026-12-05, finding 2; acrobot 66332).
 *
 * What the pure specs cannot say: that the guard reads the class and the hold from the SHARED `Document` row that the mirror trigger keeps
 * for the three original tables, that a refused deletion writes NOTHING (the document, its host and the original row all stay), that a
 * `HOST_LIFETIME` or class-less document goes with its host exactly as before, and that a hold set while the deletion runs is not missed.
 *
 * WHAT TURNS IT RED: a deletion that goes through with a held, PERMANENT, dated-and-not-yet-expired or dated-without-a-date document; a
 * refusal that still removes the host or a row; a `HOST_LIFETIME` / null / expired document that is now refused; and, for the two races,
 * a hold that arrives between the read and the delete and the delete goes through anyway.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "RGD-";
const TEST_CUSTOMER = "RETENTION-GUARD-TEST";

describe(
  "a megőrzés őrzője a gazda- és a dokumentum-sor törlésén (valódi adatbázis)",
  { skip: gate.mode === "skip" },
  () => {
    const jobRepository = new ServiceJobDeleteRepository();
    const worksheetRepository = new WorksheetDeleteRepository();
    const documentsRepository = new ServiceJobDocumentsRepository();
    let customerId = "";
    let departmentId = "";
    let actorId = "";
    let counter = 0;

    async function removeLeftovers() {
      await prisma.serviceJob.deleteMany({
        where: { jobNumber: { startsWith: PREFIX } },
      });
      await prisma.serviceJobDeletion.deleteMany({
        where: { jobNumber: { startsWith: PREFIX } },
      });
      await prisma.auditLog.deleteMany({
        where: { user: { email: "retention-guard-test@example.invalid" } },
      });
      const customers = await prisma.customer.findMany({
        where: { customerNumber: { startsWith: TEST_CUSTOMER } },
        select: { id: true },
      });
      const ids = customers.map((customer) => customer.id);
      if (ids.length) {
        await prisma.worksheet.deleteMany({
          where: { customerId: { in: ids } },
        });
        await prisma.worksheetDepartment.deleteMany({
          where: { customerId: { in: ids } },
        });
        await prisma.customer.deleteMany({ where: { id: { in: ids } } });
      }
      await prisma.user.deleteMany({
        where: { email: "retention-guard-test@example.invalid" },
      });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      actorId = (
        await prisma.user.create({
          data: {
            email: "retention-guard-test@example.invalid",
            displayName: "Megorzes orzo teszt felhasznalo",
            role: "OWNER",
          },
          select: { id: true },
        })
      ).id;
      customerId = (
        await prisma.customer.create({
          data: {
            customerNumber: `${TEST_CUSTOMER}-${Date.now() % 1_000_000}`,
            type: "COMPANY",
            displayName: "Megorzes orzo teszt",
          },
          select: { id: true },
        })
      ).id;
      departmentId = (
        await prisma.worksheetDepartment.create({
          data: { customerId, code: "RGD", name: "Orzo" },
          select: { id: true },
        })
      ).id;
    });

    after(async () => {
      await removeLeftovers();
    });

    const FUTURE = new Date("2099-01-01T00:00:00Z");
    const PAST = new Date("2020-01-01T00:00:00Z");

    const job = async () => {
      counter += 1;
      return await prisma.serviceJob.create({
        data: {
          jobNumber: `${PREFIX}${String(counter).padStart(3, "0")}`,
          title: "orzo teszt",
          customerId,
          departmentId,
        },
        select: { id: true, jobNumber: true },
      });
    };
    const jobDocument = async (jobId: string, name: string) =>
      (
        await prisma.serviceJobDocument.create({
          data: {
            serviceJobId: jobId,
            type: "PHOTO",
            fileName: `${PREFIX}${name}`,
            contentType: "application/pdf",
            sizeBytes: 3,
            sha256: "a".repeat(64),
            content: Uint8Array.from([1, 2, 3]),
          },
          select: { id: true },
        })
      ).id;
    // OTHER, a HOST_LIFETIME role: the signed sheet is ACCOUNTING_8Y since c2, and would refuse every deletion below by itself
    const worksheetDocument = async (
      worksheetId: string,
      name: string,
      type: "OTHER" | "SIGNED_SHEET" = "OTHER",
    ) =>
      (
        await prisma.worksheetDocument.create({
          data: {
            worksheetId,
            type,
            fileName: `${PREFIX}${name}`,
            contentType: "application/pdf",
            sizeBytes: 3,
            sha256: "b".repeat(64),
            content: Uint8Array.from([1, 2, 3]),
          },
          select: { id: true },
        })
      ).id;
    const standaloneSheet = async () =>
      (
        await prisma.worksheet.create({
          data: {
            customerId,
            departmentId,
            versions: { create: { version: 1, subject: "munka" } },
          },
          select: { id: true },
        })
      ).id;
    const classify = (
      id: string,
      data: {
        retentionClass?: string | null;
        retentionUntil?: Date | null;
      },
    ) => prisma.document.update({ where: { id }, data });
    const hold = (id: string) =>
      prisma.document.update({
        where: { id },
        data: {
          retentionHoldAt: new Date(),
          retentionHoldReason: "NAV ellenorzes",
          retentionHoldById: actorId,
        },
      });
    const removeJob = (id: string, afterRead?: () => Promise<void>) =>
      jobRepository.remove({
        id,
        actorUserId: actorId,
        refusal: serviceJobDeleteRefusal,
        afterRead,
      });
    const removeSheet = (id: string, afterRead?: () => Promise<void>) =>
      worksheetRepository.remove({
        id,
        actorUserId: actorId,
        refusal: worksheetDeleteRefusal,
        afterRead,
      });

    /**
     * Every refusal is judged by what STAYED, not by the message alone: the host, the original row and the mirror row must all be there.
     * A guard that speaks and then deletes anyway (the family barracuda's rule calls "an error and a write") would pass a message-only check.
     */
    async function assertStayed(jobId: string, documentId: string) {
      assert.equal(await prisma.serviceJob.count({ where: { id: jobId } }), 1);
      assert.equal(
        await prisma.serviceJobDocument.count({ where: { id: documentId } }),
        1,
      );
      assert.equal(
        await prisma.document.count({ where: { id: documentId } }),
        1,
      );
    }

    for (const [label, data, expected] of [
      [
        "örök megőrzésű (PERMANENT)",
        { retentionClass: "PERMANENT" },
        /örök megőrzésű, nem jár le/,
      ],
      [
        "ACCOUNTING_8Y, a lejárata még nem jött el",
        { retentionClass: "ACCOUNTING_8Y", retentionUntil: FUTURE },
        /számviteli \(8 éves\) megőrzésű, lejár: 2099\. 01\. 01\./,
      ],
      [
        // since c2 the database dates an ACCOUNTING_8Y row itself, so the dated class without a date is a CLAIM_5Y here
        "CLAIM_5Y lejárati dátum nélkül (a dátum hiánya nem lejárt)",
        { retentionClass: "CLAIM_5Y" },
        /lejárati dátum nélkül/,
      ],
    ] as const) {
      it(`a hibajegy törlése megtagadva, ha egy dokumentuma ${label}: semmi nem törlődik, a mondat megnevezi a dokumentumot és az okot`, async () => {
        const { id } = await job();
        const documentId = await jobDocument(id, "megtartott.pdf");
        await classify(documentId, data);

        await assert.rejects(
          removeJob(id),
          (error: unknown) =>
            error instanceof Error &&
            error.message.includes(`${PREFIX}megtartott.pdf`) &&
            // for a person: no raw id and no class code in the sentence (acrobot 66517)
            !error.message.includes(documentId) &&
            !/PERMANENT|ACCOUNTING_8Y|CLAIM_5Y|TRANSIENT/.test(error.message) &&
            expected.test(error.message),
        );
        await assertStayed(id, documentId);
      });
    }

    it("a visszatartott dokumentum akkor is tilt, ha a lejárata megvolna, és a munkalapja alatti is tilt", async () => {
      const { id } = await job();
      const sheet = await prisma.worksheet.create({
        data: {
          customerId,
          departmentId,
          serviceJobId: id,
          versions: { create: { version: 1, subject: "munka" } },
        },
        select: { id: true },
      });
      const documentId = await worksheetDocument(sheet.id, "lap.pdf");
      await classify(documentId, {
        retentionClass: "ACCOUNTING_8Y",
        retentionUntil: PAST,
      });
      await hold(documentId);

      await assert.rejects(
        removeJob(id),
        /visszatartva .* óta: NAV ellenorzes/,
      );
      assert.equal(await prisma.serviceJob.count({ where: { id } }), 1);
      assert.equal(
        await prisma.worksheetDocument.count({ where: { id: documentId } }),
        1,
      );
    });

    it("a HOST_LIFETIME, az osztály nélküli és a már lejárt dokumentum a gazdával megy, ugyanúgy, mint eddig", async () => {
      const { id } = await job();
      const lifetime = await jobDocument(id, "elete.pdf");
      const noClass = await jobDocument(id, "nincs.pdf");
      const expired = await jobDocument(id, "lejart.pdf");
      await classify(lifetime, { retentionClass: "HOST_LIFETIME" });
      await classify(noClass, { retentionClass: null });
      await classify(expired, {
        retentionClass: "ACCOUNTING_8Y",
        retentionUntil: PAST,
      });

      const removed = await removeJob(id);
      assert.ok(removed);
      assert.equal(await prisma.serviceJob.count({ where: { id } }), 0);
      assert.equal(
        await prisma.document.count({
          where: { id: { in: [lifetime, noClass, expired] } },
        }),
        0,
      );
    });

    it("az önálló munkalap törlése is kérdez: a visszatartott dokumentum megállítja, az osztály nélküli nem", async () => {
      const held = await standaloneSheet();
      const heldDocument = await worksheetDocument(held, "tart.pdf");
      await hold(heldDocument);
      await assert.rejects(removeSheet(held), /visszatartva/);
      assert.equal(await prisma.worksheet.count({ where: { id: held } }), 1);
      assert.equal(
        await prisma.document.count({ where: { id: heldDocument } }),
        1,
      );

      const free = await standaloneSheet();
      const freeDocument = await worksheetDocument(free, "szabad.pdf");
      await classify(freeDocument, { retentionClass: null });
      assert.ok(await removeSheet(free));
      assert.equal(await prisma.worksheet.count({ where: { id: free } }), 0);
    });

    /*
      THE SIGNED SHEET, AS THE MIRROR CLASSES IT (c2, t-20261205-dokumodell-torlo): ACCOUNTING_8Y from the day it was stored, so the
      worksheet under it cannot be deleted for eight years. Nothing is set by hand here: the class and the date are the database's.
    */
    it("az aláírt lap (ACCOUNTING_8Y, a tükör adja) nyolc évig megállítja a munkalap törlését", async () => {
      const id = await standaloneSheet();
      const documentId = await worksheetDocument(
        id,
        "alairt.pdf",
        "SIGNED_SHEET",
      );
      await assert.rejects(
        removeSheet(id),
        /számviteli \(8 éves\) megőrzésű, lejár: /,
      );
      assert.equal(await prisma.worksheet.count({ where: { id } }), 1);
      assert.equal(
        await prisma.document.count({ where: { id: documentId } }),
        1,
      );
    });

    /**
     * THE RACE ON A HOST DELETION: the facts are read, and only then does another connection set a hold. The deletion runs Serializable
     * and the mirror trigger removes the `Document` row the hold just changed, so the delete must fail (P2034) and the document stay.
     * WHAT TURNS IT RED: a deletion that reads the retention facts outside the deleting transaction, or at a weaker isolation level.
     */
    it("a tényolvasás után beállított hold elbuktatja a hibajegy törlését (P2034), és a dokumentum megmarad", async () => {
      const { id } = await job();
      const documentId = await jobDocument(id, "verseny.pdf");
      await classify(documentId, { retentionClass: "HOST_LIFETIME" });

      await assert.rejects(
        removeJob(id, async () => {
          await hold(documentId);
        }),
        (error: unknown) =>
          (error as { code?: string } | null)?.code === "P2034",
      );
      await assertStayed(id, documentId);
    });

    it("a tényolvasás után beállított hold elbuktatja az önálló munkalap törlését is (P2034)", async () => {
      const id = await standaloneSheet();
      const documentId = await worksheetDocument(id, "verseny-lap.pdf");

      await assert.rejects(
        removeSheet(id, async () => {
          await hold(documentId);
        }),
        (error: unknown) =>
          (error as { code?: string } | null)?.code === "P2034",
      );
      assert.equal(await prisma.worksheet.count({ where: { id } }), 1);
      assert.equal(
        await prisma.document.count({ where: { id: documentId } }),
        1,
      );
    });

    describe("a hibajegy dokumentum-sorának törlése", () => {
      it("megtagadva, ha a dokumentum megőrzés alatt áll: a sor, a tükör és a naplóbejegyzés hiánya mind mérve", async () => {
        const { id } = await job();
        const documentId = await jobDocument(id, "szamla.pdf");
        await classify(documentId, { retentionClass: "PERMANENT" });
        const auditBefore = await prisma.auditLog.count({
          where: { entityType: "ServiceJob", entityId: id },
        });

        await assert.rejects(
          documentsRepository.deleteDocument(id, documentId, actorId),
          DocumentRetainedException,
        );
        await assertStayed(id, documentId);
        assert.equal(
          await prisma.auditLog.count({
            where: { entityType: "ServiceJob", entityId: id },
          }),
          auditBefore,
          "a megtagadott törlés nem írhat naplót",
        );
      });

      it("a HOST_LIFETIME és az osztály nélküli sor törlése megy, ugyanúgy, mint eddig", async () => {
        const { id } = await job();
        const lifetime = await jobDocument(id, "elete.pdf");
        const noClass = await jobDocument(id, "nincs.pdf");
        await classify(lifetime, { retentionClass: "HOST_LIFETIME" });

        assert.ok(
          await documentsRepository.deleteDocument(id, lifetime, actorId),
        );
        assert.ok(
          await documentsRepository.deleteDocument(id, noClass, actorId),
        );
        assert.equal(
          await prisma.document.count({
            where: { id: { in: [lifetime, noClass] } },
          }),
          0,
        );
      });

      /**
       * THE ONE WAY OUT (acrobot 66351), on the job document row: an administrator's override with a reason removes a PERMANENT document's row and
       * the audit log records it; a hold is never overridden; without an override (a non-administrator or no reason) it stays 409.
       */
      it("a felülírással (admin, indok) a PERMANENT dokumentum sora törölhető, és az audit napló rögzíti; felülírás nélkül és hold mellett 409", async () => {
        const { id } = await job();
        const documentId = await jobDocument(id, "felulir.pdf");
        await classify(documentId, { retentionClass: "PERMANENT" });
        const override = { reason: "hibás feltöltés", actorRole: "ADMIN" };

        await assert.rejects(
          documentsRepository.deleteDocument(id, documentId, actorId),
          DocumentRetainedException,
        );
        await assertStayed(id, documentId);

        await hold(documentId);
        await assert.rejects(
          documentsRepository.deleteDocument(id, documentId, actorId, override),
          (error: unknown) =>
            error instanceof DocumentRetainedException &&
            error.message.includes("A visszatartást előbb fel kell oldani"),
        );
        await assertStayed(id, documentId);
        assert.equal(
          await prisma.auditLog.count({
            where: { action: RETENTION_OVERRIDE_ACTION, entityId: documentId },
          }),
          0,
        );

        await prisma.document.update({
          where: { id: documentId },
          data: {
            retentionHoldAt: null,
            retentionHoldReason: null,
            retentionHoldById: null,
          },
        });
        assert.ok(
          await documentsRepository.deleteDocument(
            id,
            documentId,
            actorId,
            override,
          ),
        );
        assert.equal(
          await prisma.document.count({ where: { id: documentId } }),
          0,
        );
        const entries = await prisma.auditLog.findMany({
          where: { action: RETENTION_OVERRIDE_ACTION, entityId: documentId },
        });
        assert.equal(entries.length, 1);
        assert.deepEqual(entries[0]?.metadata, {
          hostType: "SERVICE_JOB",
          hostId: id,
          fileName: `${PREFIX}felulir.pdf`,
          retentionClass: "PERMANENT",
          retentionUntil: null,
          reason: "hibás feltöltés",
          actorRole: "ADMIN",
        });
        assert.equal(entries[0]?.userId, actorId);
      });

      /**
       * THE LOCK: another connection has set a hold and not yet committed. The deletion must wait for it and then SEE it, not read the old
       * state and delete a row that is about to be held. Ordered by construction (the hold's update is awaited before the deletion starts), so
       * the outcome does not depend on timing. WHAT TURNS IT RED: a deletion that reads the class and the hold without locking the row first.
       */
      it("a másik kapcsolat még nem véglegesített holdját megvárja és látja, tehát nem töröl", async () => {
        const { id } = await job();
        const documentId = await jobDocument(id, "tart.pdf");
        await classify(documentId, { retentionClass: "HOST_LIFETIME" });

        let release: () => void = () => undefined;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        let holding: () => void = () => undefined;
        const holdSet = new Promise<void>((resolve) => {
          holding = resolve;
        });
        const holder = prisma.$transaction(async (tx) => {
          await tx.document.update({
            where: { id: documentId },
            data: {
              retentionHoldAt: new Date(),
              retentionHoldReason: "NAV ellenorzes",
              retentionHoldById: actorId,
            },
          });
          holding();
          await released;
        });
        await holdSet;

        const deletion = documentsRepository.deleteDocument(
          id,
          documentId,
          actorId,
        );
        // the deletion is now waiting on the row lock; let the hold commit
        await new Promise((resolve) => setTimeout(resolve, 300));
        release();
        await holder;

        await assert.rejects(deletion, DocumentRetainedException);
        await assertStayed(id, documentId);
      });
    });
  },
);
