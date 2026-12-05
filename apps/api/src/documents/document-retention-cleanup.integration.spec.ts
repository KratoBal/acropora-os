import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import type { DocumentKey } from "../service-assets/document-store/document-store.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";

import type { RetentionRow } from "./document-retention.js";
import { applyRetentionCleanup } from "./document-retention-cleanup.js";

/**
 * THE RETENTION CLEANUP'S REMOVAL, ON A REAL DATABASE (task t-20261205-dokumodell-torlo).
 *
 * The unit spec measures the order of the steps against a stand-in. What only Postgres can show:
 *
 *   1. a mirror goes from its ORIGINAL table, and the real mirror trigger takes the `Document` (and its link) with it
 *   2. an own document goes itself, its links by cascade
 *   3. every removal leaves one `AuditLog` row, and a kept document none
 *   4. the decision is taken again UNDER THE LOCK: a hold set by a transaction that holds the `Document` row while the cleanup
 *      starts makes the cleanup wait, and then keep the document. A cleanup that read without the lock would remove it.
 *   5. a document whose file the cleanup could not delete (the volume is off) keeps its row
 *
 * The cleanup is handed ONLY this suite's rows (the `fileName` prefix), never the whole table: the CI database is shared by the
 * suites, and a removal must not reach another suite's document.
 */
const gate = integrationDatabaseGate(process.env);

const PREFIX = "DOCAPPLY-INT-";
const PAST = new Date("2026-01-01T00:00:00Z");

async function suiteRows(): Promise<RetentionRow[]> {
  return prisma.document.findMany({
    where: { fileName: { startsWith: PREFIX } },
    orderBy: { id: "asc" },
    select: {
      id: true,
      kind: true,
      sizeBytes: true,
      retentionClass: true,
      retentionUntil: true,
      retentionHoldAt: true,
      retentionHoldReason: true,
      links: { select: { ownerType: true, ownerId: true, role: true } },
    },
  });
}

describe(
  "A megorzesi takarito eles torlese",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now() % 1_000_000}`;
    const id = (name: string) => `docapply${suffix}${name}`;
    let customerId = "";
    let departmentId = "";
    let supplierId = "";
    let assetId = "";
    let worksheetId = "";
    let jobId = "";
    const store = new InMemoryDocumentStore();

    async function cleanUp() {
      await prisma.auditLog.deleteMany({
        where: { entityType: "Document", entityId: { startsWith: "docapply" } },
      });
      await prisma.document.deleteMany({
        where: { fileName: { startsWith: PREFIX }, mirrored: false },
      });
      await prisma.serviceJob.deleteMany({
        where: { jobNumber: { startsWith: PREFIX } },
      });
      await prisma.asset.deleteMany({
        where: { assetNumber: { startsWith: PREFIX } },
      });
      await prisma.worksheet.deleteMany({
        where: { customer: { customerNumber: { startsWith: PREFIX } } },
      });
      await prisma.worksheetDepartment.deleteMany({
        where: { customer: { customerNumber: { startsWith: PREFIX } } },
      });
      await prisma.customer.deleteMany({
        where: { customerNumber: { startsWith: PREFIX } },
      });
      await prisma.supplier.deleteMany({
        where: { code: { startsWith: PREFIX } },
      });
    }

    const file = (name: string, size: number) => ({
      fileName: `${PREFIX}${name}`,
      contentType: "application/pdf",
      sizeBytes: size,
      sha256: String(size).repeat(64).slice(0, 64),
    });

    const expire = (documentId: string) =>
      prisma.document.update({
        where: { id: documentId },
        data: { retentionClass: "TRANSIENT", retentionUntil: PAST },
        select: { id: true },
      });

    const auditRows = (documentId: string) =>
      prisma.auditLog.count({
        where: {
          entityType: "Document",
          entityId: documentId,
          action: "document.retention_removed",
        },
      });

    const keyOf = (
      owner: DocumentKey["owner"],
      ownerId: string,
      documentId: string,
    ): DocumentKey => ({ owner, ownerId, documentId });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await cleanUp();
      customerId = (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}${suffix}`,
            type: "COMPANY",
            displayName: `Takarito teszt ${suffix}`,
          },
        })
      ).id;
      departmentId = (
        await prisma.worksheetDepartment.create({
          data: { customerId, code: "DAP", name: "Takarito teszt" },
        })
      ).id;
      supplierId = (
        await prisma.supplier.create({
          data: { code: `${PREFIX}${suffix}`, name: "Takarito teszt szallito" },
        })
      ).id;
      assetId = (
        await prisma.asset.create({
          data: {
            assetNumber: `${PREFIX}${suffix}`,
            name: "Takarito teszt eszkoz",
            supplierId,
            departmentId,
          },
        })
      ).id;
      worksheetId = (
        await prisma.worksheet.create({ data: { customerId, departmentId } })
      ).id;
      jobId = (
        await prisma.serviceJob.create({
          data: {
            jobNumber: `${PREFIX}${suffix}`,
            title: "Takarito teszt hibajegy",
            customerId,
            departmentId,
          },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await cleanUp();
      nincsMaradek([
        {
          nev: "a suite dokumentuma bent maradt",
          darab: await prisma.document.count({
            where: { fileName: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite audit-sora bent maradt",
          darab: await prisma.auditLog.count({
            where: {
              entityType: "Document",
              entityId: { startsWith: "docapply" },
            },
          }),
        },
        {
          nev: "a suite vevoje bent maradt",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: PREFIX } },
          }),
        },
      ]);
    });

    it("a tukrot az eredeti tablajabol viszi (a trigger viszi a Document-et es a linket), a fajlt a gazda kulcsa alatt, audit-sorral", async () => {
      const jobDoc = id("job");
      const key = keyOf("service-job", jobId, jobDoc);
      await store.put(key, Uint8Array.from([1, 2, 3]));
      await prisma.serviceJobDocument.create({
        data: {
          id: jobDoc,
          serviceJobId: jobId,
          type: "PHOTO",
          ...file("jegy.pdf", 3),
          storageKey: `service-jobs/${jobId}/${jobDoc}`,
        },
      });
      await expire(jobDoc);
      const permanent = (
        await prisma.assetDocument.create({
          data: {
            assetId,
            type: "INVOICE",
            ...file("szamla.pdf", 4),
            content: Uint8Array.from([4]),
          },
        })
      ).id;

      const result = await applyRetentionCleanup(await suiteRows(), {
        db: prisma,
        store,
        volumeEnabled: true,
        now: new Date(),
      });
      assert.equal(result.removed, 1, result.lines.join("\n"));
      assert.equal(result.failed + result.orphaned + result.kept, 0);
      assert.equal(
        await prisma.serviceJobDocument.count({ where: { id: jobDoc } }),
        0,
      );
      assert.equal(await prisma.document.count({ where: { id: jobDoc } }), 0);
      assert.equal(
        await prisma.documentLink.count({ where: { documentId: jobDoc } }),
        0,
      );
      assert.equal(await store.get(key), null, "a fajl bent maradt");
      assert.equal(await auditRows(jobDoc), 1);
      // the PERMANENT invoice next to it is not touched
      assert.equal(
        await prisma.assetDocument.count({ where: { id: permanent } }),
        1,
      );
    });

    it("a sajat dokumentumot maga viszi, a linkjeivel, audit-sorral", async () => {
      const own = id("own");
      await prisma.document.create({
        data: {
          id: own,
          kind: "OTHER",
          ...file("sajat.pdf", 5),
          content: Uint8Array.from([5]),
          retentionClass: "TRANSIENT",
          retentionUntil: PAST,
          links: {
            create: [
              { ownerType: "SUPPLIER", ownerId: supplierId, role: "OTHER" },
            ],
          },
        },
        select: { id: true },
      });
      assert.equal(
        (
          await prisma.document.findUniqueOrThrow({
            where: { id: own },
            select: { mirrored: true },
          })
        ).mirrored,
        false,
      );
      const result = await applyRetentionCleanup(await suiteRows(), {
        db: prisma,
        store,
        volumeEnabled: false,
        now: new Date(),
      });
      assert.equal(result.removed, 1, result.lines.join("\n"));
      assert.equal(await prisma.document.count({ where: { id: own } }), 0);
      assert.equal(
        await prisma.documentLink.count({ where: { documentId: own } }),
        0,
      );
      assert.equal(await auditRows(own), 1);
    });

    it("a fajlt nem tudna torolni (kikapcsolt tarolo): a sor marad, audit-sor nincs", async () => {
      const assetDoc = id("vol");
      await prisma.assetDocument.create({
        data: {
          id: assetDoc,
          assetId,
          type: "MANUAL",
          ...file("kezikonyv.pdf", 6),
          storageKey: `assets/${assetId}/${assetDoc}`,
        },
      });
      await expire(assetDoc);
      const result = await applyRetentionCleanup(await suiteRows(), {
        db: prisma,
        store,
        volumeEnabled: false,
        now: new Date(),
      });
      assert.equal(result.kept, 1, result.lines.join("\n"));
      assert.equal(result.removed, 0);
      assert.equal(
        await prisma.assetDocument.count({ where: { id: assetDoc } }),
        1,
      );
      assert.equal(await auditRows(assetDoc), 0);
      await prisma.assetDocument.delete({ where: { id: assetDoc } });
    });

    it("a zar alatt ujraellenoriz: a sort tarto tranzakcio visszatartasa utan a takarito var, majd megtartja", async () => {
      const sheetDoc = id("sheet");
      await prisma.worksheetDocument.create({
        data: {
          id: sheetDoc,
          worksheetId,
          type: "GENERATED_SHEET",
          ...file("munkalap.pdf", 7),
          content: Uint8Array.from([7]),
        },
      });
      await expire(sheetDoc);
      // the list is taken BEFORE the hold: it names the document
      const snapshot = await suiteRows();
      assert.ok(snapshot.some((row) => row.id === sheetDoc));

      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked: () => void = () => undefined;
      const isLocked = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holder = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM "Document" WHERE "id" = ${sheetDoc} FOR UPDATE`;
          await tx.document.update({
            where: { id: sheetDoc },
            data: {
              retentionHoldAt: new Date(),
              retentionHoldReason: "ado-ellenorzes",
            },
            select: { id: true },
          });
          locked();
          await released;
        },
        { timeout: 20_000 },
      );
      await isLocked;

      let settled = false;
      const cleanup = applyRetentionCleanup(snapshot, {
        db: prisma,
        store,
        volumeEnabled: true,
        now: new Date(),
      }).finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(settled, false, "a takarito nem vart a sor zarjara");
      release();
      await holder;
      const result = await cleanup;

      assert.equal(result.removed, 0, result.lines.join("\n"));
      assert.equal(result.kept, 1);
      assert.match(result.lines.join("\n"), /MARAD .*ado-ellenorzes/);
      assert.equal(
        await prisma.worksheetDocument.count({ where: { id: sheetDoc } }),
        1,
      );
      assert.equal(await auditRows(sheetDoc), 0);
    });
  },
);
