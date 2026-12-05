import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import {
  DocumentRetainedException,
  RETENTION_OVERRIDE_ACTION,
} from "../documents/document-retention-guard.js";
import { PartnerOrdersRepository } from "./partner-orders.repository.js";

/**
 * THE ORDER DOCUMENT'S ROW DELETION ASKS THE RETENTION GUARD (task t-20261204-dokumodell-leltar, c1b; barracuda on #3215; acrobot 66364).
 *
 * `PartnerOrderDocument` is mirrored into the shared store since 2026-12-05, so it can carry a class and a hold, and `deleteDocument` used to
 * ask neither. Measured on a real database, by what STAYED: the row, its mirror and the audit log.
 *
 * WHAT TURNS IT RED: a deletion that goes through with a held or not-yet-expired document; a refusal that still removes the row; an
 * administrator's override that is not recorded (who, which document, which class, why) or that works on a hold; a missing document that
 * is no longer reported as zero rows.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "PODOC-RET-";
const PDF = Buffer.from("%PDF-1.4\n% partner order retention test\n%%EOF\n");

describe(
  "a megrendelés dokumentum-sorának törlése és a megőrzés (valódi adatbázis)",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new PartnerOrdersRepository();
    const suffix = `${Date.now() % 1_000_000}`;
    let orderId = "";
    let actorId = "";
    let counter = 0;

    async function cleanUp() {
      await prisma.auditLog.deleteMany({
        where: { user: { email: "order-retention-test@example.invalid" } },
      });
      await prisma.partnerOrderDocument.deleteMany({
        where: { fileName: { startsWith: PREFIX } },
      });
      await prisma.partnerOrder.deleteMany({
        where: { orderNumber: { startsWith: PREFIX } },
      });
      await prisma.quoteAcceptance.deleteMany({
        where: { quote: { quoteNumber: { startsWith: PREFIX } } },
      });
      await prisma.quoteVersion.deleteMany({
        where: { quote: { quoteNumber: { startsWith: PREFIX } } },
      });
      await prisma.quote.deleteMany({
        where: { quoteNumber: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({
        where: { email: "order-retention-test@example.invalid" },
      });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await cleanUp();
      actorId = (
        await prisma.user.create({
          data: {
            email: "order-retention-test@example.invalid",
            displayName: "Megrendeles megorzes teszt felhasznalo",
            role: "OWNER",
          },
          select: { id: true },
        })
      ).id;
      const quote = await prisma.quote.create({
        data: {
          quoteNumber: `${PREFIX}${suffix}`,
          title: `${PREFIX}${suffix}`,
        },
        select: { id: true },
      });
      const version = await prisma.quoteVersion.create({
        data: {
          quoteId: quote.id,
          versionNumber: 1,
          validUntil: new Date("2027-01-01"),
          priceDisplay: "NET",
        },
        select: { id: true },
      });
      const acceptance = await prisma.quoteAcceptance.create({
        data: {
          quoteId: quote.id,
          quoteVersionId: version.id,
          source: "PHONE",
          acceptedAt: new Date("2026-11-01T08:00:00Z"),
        },
        select: { id: true },
      });
      orderId = (
        await prisma.partnerOrder.create({
          data: {
            orderNumber: `${PREFIX}${suffix}`,
            quoteId: quote.id,
            quoteVersionId: version.id,
            acceptanceId: acceptance.id,
          },
          select: { id: true },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await cleanUp();
      nincsMaradek([
        {
          nev: "a suite dokumentum-tukre bent maradt",
          darab: await prisma.document.count({
            where: { fileName: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite megrendelese bent maradt",
          darab: await prisma.partnerOrder.count({
            where: { orderNumber: { startsWith: PREFIX } },
          }),
        },
      ]);
    });

    const document = async (
      step: "INVOICE" | "OTHER" = "OTHER",
      classify?: { retentionClass: string; retentionUntil?: Date },
    ) => {
      counter += 1;
      const row = await prisma.partnerOrderDocument.create({
        data: {
          orderId,
          step,
          fileName: `${PREFIX}${counter}.pdf`,
          contentType: "application/pdf",
          sizeBytes: PDF.length,
          content: Uint8Array.from(PDF),
        },
        select: { id: true },
      });
      if (classify)
        await prisma.document.update({ where: { id: row.id }, data: classify });
      return row.id;
    };
    const hold = (id: string) =>
      prisma.document.update({
        where: { id },
        data: {
          retentionHoldAt: new Date(),
          retentionHoldReason: "NAV ellenorzes",
          retentionHoldById: actorId,
        },
      });
    const auditOf = (documentId: string) =>
      prisma.auditLog.findMany({
        where: { action: RETENTION_OVERRIDE_ACTION, entityId: documentId },
      });
    const override = { reason: "hibás feltöltés", actorRole: "ADMIN" };

    async function assertStayed(documentId: string) {
      assert.equal(
        await prisma.partnerOrderDocument.count({ where: { id: documentId } }),
        1,
      );
      assert.equal(
        await prisma.document.count({ where: { id: documentId } }),
        1,
      );
    }

    it("a gazdával élő és az osztály nélküli dokumentum sora törölhető, ugyanúgy, mint eddig, és a tükör vele megy", async () => {
      const other = await document("OTHER", {
        retentionClass: "HOST_LIFETIME",
      });
      const plain = await document("OTHER");
      await prisma.document.update({
        where: { id: plain },
        data: { retentionClass: null },
      });

      assert.equal(await repository.deleteDocument(orderId, other, actorId), 1);
      assert.equal(await repository.deleteDocument(orderId, plain, actorId), 1);
      assert.equal(
        await prisma.document.count({ where: { id: { in: [other, plain] } } }),
        0,
      );
    });

    it("a nem létező dokumentum nulla sor, és nem kérdez semmit", async () => {
      assert.equal(
        await repository.deleteDocument(orderId, "nincs", actorId),
        0,
      );
    });

    it("az örök és a lejáratlan lejáratos osztályú dokumentum sora 409, és megmarad minden, naplóbejegyzés nélkül", async () => {
      const permanent = await document("INVOICE", {
        retentionClass: "PERMANENT",
      });
      const dated = await document("OTHER", {
        retentionClass: "ACCOUNTING_8Y",
        retentionUntil: new Date("2099-01-01T00:00:00Z"),
      });

      for (const id of [permanent, dated]) {
        await assert.rejects(
          repository.deleteDocument(orderId, id, actorId),
          (error: unknown) =>
            error instanceof DocumentRetainedException &&
            // the id stays on the exception for a machine, not in the sentence (acrobot 66517)
            error.retained.some((doc) => doc.id === id) &&
            !error.message.includes(id) &&
            error.message.includes(
              "Tulajdonos vagy adminisztrátor indok megadásával törölheti",
            ),
        );
        await assertStayed(id);
        assert.equal((await auditOf(id)).length, 0);
      }
    });

    it("az adminisztrátor indokkal törölheti, és az audit napló rögzíti: gazda, osztály, indok, ki", async () => {
      const id = await document("INVOICE", { retentionClass: "PERMANENT" });

      assert.equal(
        await repository.deleteDocument(orderId, id, actorId, override),
        1,
      );

      assert.equal(await prisma.document.count({ where: { id } }), 0);
      const [entry, ...rest] = await auditOf(id);
      assert.equal(rest.length, 0, "pontosan egy bejegyzés");
      assert.equal(entry?.userId, actorId);
      assert.deepEqual(entry?.metadata, {
        hostType: "ORDER",
        hostId: orderId,
        fileName: `${PREFIX}${counter}.pdf`,
        retentionClass: "PERMANENT",
        retentionUntil: null,
        reason: "hibás feltöltés",
        actorRole: "ADMIN",
      });
    });

    it("a visszatartott dokumentum sorát az adminisztrátor sem törölheti: előbb fel kell oldani a visszatartást", async () => {
      const id = await document("INVOICE", { retentionClass: "PERMANENT" });
      await hold(id);

      await assert.rejects(
        repository.deleteDocument(orderId, id, actorId, override),
        (error: unknown) =>
          error instanceof DocumentRetainedException &&
          error.message.includes("A visszatartást előbb fel kell oldani"),
      );
      await assertStayed(id);
      assert.equal((await auditOf(id)).length, 0);
    });
  },
);
