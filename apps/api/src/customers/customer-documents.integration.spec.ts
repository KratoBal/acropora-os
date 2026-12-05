import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { ConflictException } from "@nestjs/common";
import { prisma } from "@acropora/database";
import { PARTNER_DOCUMENT_ROLES } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";
import { OwnedDocumentsRepository } from "../documents/owned-documents.repository.js";
import { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import {
  PartnerMergeRepository,
  PartnerMergeService,
} from "../partner-merge/partner-merge.service.js";

/**
 * THE PARTNER'S (CUSTOMER'S) DOCUMENTS IN THE DATABASE (task t-20261204-dokumodell-tar, step 2, the partner slice).
 *
 *   1. each partner role gets its class from `document_retention_class_for`: the contract ACCOUNTING_8Y with its date filled by the database
 *      (the day it was stored plus eight years, c2), "other" HOST_LIFETIME; so unlinking the last link takes an "other" and leaves the contract
 *      without an owner, for the cleanup to judge
 *   2. a customer that still has documents is not physically deleted by the database (the backstop for the paths that do not ask: the partner
 *      migration's restore, the rental cleanup, the demo-data cleaner)
 *   3. the partner merge MOVES the merged row's documents to the kept row (log, undo, and a collision when both rows hold the same document)
 *   4. a role with no right on the links can still delete a customer that has none (the guard runs with its owner's rights)
 *
 * The route gates (the internal door before the store, the mirror row's refused upload) are the controller spec's.
 */
const gate = integrationDatabaseGate(process.env);

const PREFIX = "CUSDOC-INT-";
const PDF = Buffer.from("%PDF-1.4\n% customer document test\n%%EOF\n");

describe(
  "A partner (vevo) dokumentumai",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now() % 1_000_000}`;
    const service = new OwnedDocumentsService(
      new OwnedDocumentsRepository(),
      new InMemoryDocumentStore(),
      false, // the inline path: no volume in this suite
    );
    let userId = "";
    let counter = 0;

    async function cleanUp() {
      await prisma.document.deleteMany({
        where: { fileName: { startsWith: PREFIX } },
      });
      // the merge test leaves a log row (and its aliases and events) that point at the customers: they go first
      const ids = (
        await prisma.customer.findMany({
          where: { customerNumber: { startsWith: PREFIX } },
          select: { id: true },
        })
      ).map((row) => row.id);
      if (ids.length > 0) {
        await prisma.customerAlias.deleteMany({
          where: { customerId: { in: ids } },
        });
        await prisma.customerMergeLog.deleteMany({
          where: { OR: [{ keptId: { in: ids } }, { mergedId: { in: ids } }] },
        });
        await prisma.domainEvent.deleteMany({
          where: { aggregateId: { in: ids } },
        });
      }
      await prisma.customer.deleteMany({
        where: { customerNumber: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({
        where: { email: { startsWith: PREFIX.toLowerCase() } },
      });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await cleanUp();
      userId = (
        await prisma.user.create({
          data: {
            email: `${PREFIX.toLowerCase()}${suffix}@example.invalid`,
            displayName: "Partner dokumentum teszt",
            role: "ADMIN",
          },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await cleanUp();
      nincsMaradek([
        {
          nev: "a suite dokumentumai bent maradtak",
          darab: await prisma.document.count({
            where: { fileName: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite vevoi bent maradtak",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite felhasznaloja bent maradt",
          darab: await prisma.user.count({
            where: { email: { startsWith: PREFIX.toLowerCase() } },
          }),
        },
      ]);
    });

    const customer = async () => {
      counter += 1;
      return (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}${suffix}-${counter}`,
            type: "COMPANY",
            displayName: `Partner dokumentum teszt ${counter}`,
          },
          select: { id: true },
        })
      ).id;
    };
    const upload = (ownerId: string, role: string, name = role) =>
      service.upload(
        { ownerType: "PARTNER", ownerId },
        role,
        {
          originalname: `${PREFIX}${name}.pdf`,
          mimetype: "application/pdf",
          buffer: PDF,
        } as Express.Multer.File,
        userId,
      );
    const classOf = async (id: string) =>
      (
        await prisma.document.findUniqueOrThrow({
          where: { id },
          select: { retentionClass: true },
        })
      ).retentionClass;

    it("a szerződés ACCOUNTING_8Y osztályt és lejáratot kap, és gazdátlanul marad az utolsó leválasztás után; az egyéb HOST_LIFETIME, és a leválasztás viszi", async () => {
      const id = await customer();
      const owner = { ownerType: "PARTNER" as const, ownerId: id };
      const expected: Record<string, string | null> = {
        CONTRACT: "ACCOUNTING_8Y",
        OTHER: "HOST_LIFETIME",
      };
      assert.deepEqual(
        Object.keys(expected).sort(),
        [...PARTNER_DOCUMENT_ROLES].sort(),
        "a teszt minden szerepet lefed",
      );
      for (const role of PARTNER_DOCUMENT_ROLES) {
        const { id: documentId } = await upload(id, role);
        assert.equal(await classOf(documentId), expected[role], role);
        if (expected[role] === "ACCOUNTING_8Y") {
          // the date is the database's (c2): the day the document was stored plus eight years
          const row = await prisma.document.findUniqueOrThrow({
            where: { id: documentId },
            select: { createdAt: true, retentionUntil: true },
          });
          const until = new Date(row.createdAt);
          until.setUTCFullYear(until.getUTCFullYear() + 8);
          assert.equal(
            row.retentionUntil?.getTime(),
            until.getTime(),
            `${role}: a lejárat a feltöltés napja + 8 év`,
          );
        }
        assert.deepEqual(
          await service.unlink(owner, documentId),
          {
            removed: true,
            documentDeleted: expected[role] === "HOST_LIFETIME",
          },
          role,
        );
        assert.equal(
          await prisma.document.count({ where: { id: documentId } }),
          expected[role] === "HOST_LIFETIME" ? 0 : 1,
          `${role}: a dokumentum sora`,
        );
      }
    });

    it("a dokumentummal bíró vevő fizikai törlését az adatbázis elutasítja, a linkek maradnak", async () => {
      const id = await customer();
      const owner = { ownerType: "PARTNER" as const, ownerId: id };
      const { id: documentId } = await upload(id, "OTHER");
      await assert.rejects(
        prisma.customer.delete({ where: { id } }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes(`customer ${id} still has 1 document link(s)`),
      );
      assert.equal(
        await prisma.documentLink.count({
          where: { ownerType: "PARTNER", ownerId: id },
        }),
        1,
      );
      // after its documents go, the customer can go
      await service.unlink(owner, documentId);
      await prisma.customer.delete({ where: { id } });
    });

    /**
     * THE MERGE MOVES THE DOCUMENTS (acrobot 66428). The merge archives the merged row, so its PARTNER links go to the kept row, with the log and the undo;
     * a document linked to BOTH rows keeps the kept row's link and the merged row's is dropped (two equal links do not fit) and built again by the undo.
     * The supplier profile's links do not move. WHAT TURNS IT RED: a merge that leaves a link on the archived row, moves the SUPPLIER ones, loses the dropped
     * link, or an undo that does not bring them all back.
     */
    it("az összevonás átviszi a dokumentumokat a megmaradó partnerre, az ütköző kapcsolatot eldobja és naplózza, a visszavonás mindent visszahoz", async () => {
      const merges = new PartnerMergeService(new PartnerMergeRepository());
      const kept = await customer();
      const merged = await customer();
      const shared = await upload(merged, "CONTRACT", "kozos");
      const onlyMerged = await upload(merged, "OTHER", "csak-megszuno");
      const onlyKept = await upload(kept, "OTHER", "csak-megmarado");
      // the same document on both rows: the merged row's link is the collision
      await prisma.documentLink.create({
        data: {
          documentId: shared.id,
          ownerType: "PARTNER",
          ownerId: kept,
          role: "CONTRACT",
        },
      });
      const linkOwners = async (documentId: string) =>
        (
          await prisma.documentLink.findMany({
            where: { documentId },
            select: { ownerType: true, ownerId: true },
          })
        )
          .map((link) => `${link.ownerType}:${link.ownerId}`)
          .sort();

      const preview = await merges.preview(kept, merged);
      assert.equal(preview.willMove.DocumentLink, 2);
      assert.ok(
        !preview.blockers.some((text) => text.includes("dokumentum")),
        preview.blockers.join(" | "),
      );

      const entry = await merges.execute(
        { keptId: kept, mergedId: merged, fingerprint: preview.fingerprint },
        userId,
      );
      assert.equal(entry.moved.DocumentLink, 2);
      assert.deepEqual(await linkOwners(shared.id), [`PARTNER:${kept}`]);
      assert.deepEqual(await linkOwners(onlyMerged.id), [`PARTNER:${kept}`]);
      assert.deepEqual(await linkOwners(onlyKept.id), [`PARTNER:${kept}`]);
      assert.equal(
        await prisma.documentLink.count({
          where: { ownerType: "PARTNER", ownerId: merged },
        }),
        0,
        "nothing stays on the archived row",
      );

      const undone = await merges.undo(entry.id, userId);
      assert.equal(undone.restored.DocumentLink, 2);
      assert.equal(undone.skipped.DocumentLink, undefined);
      assert.deepEqual(
        await linkOwners(shared.id),
        [`PARTNER:${kept}`, `PARTNER:${merged}`].sort(),
      );
      assert.deepEqual(await linkOwners(onlyMerged.id), [`PARTNER:${merged}`]);
      assert.deepEqual(await linkOwners(onlyKept.id), [`PARTNER:${kept}`]);
      const rebuilt = await prisma.documentLink.findUniqueOrThrow({
        where: {
          documentId_ownerType_ownerId: {
            documentId: shared.id,
            ownerType: "PARTNER",
            ownerId: merged,
          },
        },
        select: { role: true },
      });
      assert.equal(rebuilt.role, "CONTRACT");
    });

    /**
     * A LINK ONLY GOES ON A LIVE CUSTOMER (`partner_document_link_live_guard`, barracuda 66445). After the merge the merged row is archived and merged away; a
     * link put on it would sit where nobody looks, so the database refuses it with a named error.
     */
    it("az összevont (archivált) partnerhez az adatbázis nem enged dokumentum-kapcsolatot felvenni", async () => {
      const merges = new PartnerMergeService(new PartnerMergeRepository());
      const kept = await customer();
      const merged = await customer();
      const other = await customer();
      const { id: documentId } = await upload(other, "OTHER", "archivaltra");
      const preview = await merges.preview(kept, merged);
      await merges.execute(
        { keptId: kept, mergedId: merged, fingerprint: preview.fingerprint },
        userId,
      );

      await assert.rejects(
        prisma.documentLink.create({
          data: {
            documentId,
            ownerType: "PARTNER",
            ownerId: merged,
            role: "OTHER",
          },
        }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes(
            `customer ${merged} is archived or merged away`,
          ),
      );
      assert.equal(
        await prisma.documentLink.count({
          where: { ownerType: "PARTNER", ownerId: merged },
        }),
        0,
      );
      // a live row takes the link, and a supplier link is not this guard's business
      await prisma.documentLink.create({
        data: {
          documentId,
          ownerType: "PARTNER",
          ownerId: kept,
          role: "OTHER",
        },
      });
    });

    /**
     * THE UPLOAD IN FLIGHT (barracuda 66445: "a megszűnő sorra induló közbeni feltöltés ne csússzon át"). A link is inserted on the merged row and NOT yet
     * committed; the merge starts. The guard wrote the customer row, so the merge's own write to it meets a row changed after its snapshot and fails with
     * a serialization error, answered as 409; nothing is archived. The retry sees the link and MOVES it. WHAT TURNS IT RED: a merge that goes through
     * and archives the row while the link lands on it afterwards (the guard missing, or only a lock that creates no new row version).
     */
    it("a megszűnő partnerre induló, még nem véglegesített dokumentum-kapcsolat elbuktatja az összevonást (409), és az újrapróbálás átviszi", async () => {
      const merges = new PartnerMergeService(new PartnerMergeRepository());
      const kept = await customer();
      const merged = await customer();
      const other = await customer();
      const { id: documentId } = await upload(other, "OTHER", "uton");
      const preview = await merges.preview(kept, merged);

      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let inserted: () => void = () => undefined;
      const insertedSignal = new Promise<void>((resolve) => {
        inserted = resolve;
      });
      const uploading = prisma.$transaction(async (tx) => {
        await tx.documentLink.create({
          data: {
            documentId,
            ownerType: "PARTNER",
            ownerId: merged,
            role: "OTHER",
          },
        });
        inserted();
        await released;
      });
      await insertedSignal;

      const merging = merges.execute(
        { keptId: kept, mergedId: merged, fingerprint: preview.fingerprint },
        userId,
      );
      // the merge is now waiting on the customer row the link's guard changed; let the link commit
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();
      await uploading;

      await assert.rejects(merging, ConflictException);
      const row = await prisma.customer.findUniqueOrThrow({
        where: { id: merged },
        select: { archivedAt: true, mergedIntoId: true },
      });
      assert.equal(row.archivedAt, null, "az összevonás elmaradt");
      assert.equal(row.mergedIntoId, null);
      assert.equal(
        await prisma.documentLink.count({
          where: { documentId, ownerType: "PARTNER", ownerId: merged },
        }),
        1,
        "a feltöltés megvan",
      );

      // the retry, on a fresh snapshot, sees the link and moves it
      const retry = await merges.preview(kept, merged);
      assert.equal(retry.willMove.DocumentLink, 1);
      await merges.execute(
        { keptId: kept, mergedId: merged, fingerprint: retry.fingerprint },
        userId,
      );
      assert.equal(
        await prisma.documentLink.count({
          where: { documentId, ownerType: "PARTNER", ownerId: kept },
        }),
        1,
      );
      assert.equal(
        await prisma.documentLink.count({
          where: { documentId, ownerType: "PARTNER", ownerId: merged },
        }),
        0,
      );
    });

    /**
     * A ROLE WITH NO RIGHT ON THE LINKS deletes a customer that has none: the guard runs as its owner (SECURITY DEFINER); without that the count
     * would fail for every caller like it, links or not. A role made for the run, with exactly the rights that delete needs.
     */
    it("egy dokumentum-jog nélküli szerep törölhet link nélküli vevőt", async () => {
      const role = `cusdoc_int_${suffix}`;
      const id = await customer();
      await prisma.$executeRawUnsafe(`CREATE ROLE "${role}" NOLOGIN`);
      try {
        await prisma.$executeRawUnsafe(
          `GRANT USAGE ON SCHEMA public TO "${role}"`,
        );
        await prisma.$executeRawUnsafe(
          `GRANT SELECT, DELETE ON "Customer" TO "${role}"`,
        );
        await prisma.$transaction([
          prisma.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`),
          prisma.$executeRawUnsafe(
            `DELETE FROM "Customer" WHERE "id" = $1`,
            id,
          ),
        ]);
        assert.equal(await prisma.customer.count({ where: { id } }), 0);
      } finally {
        await prisma.customer.deleteMany({ where: { id } });
        await prisma.$executeRawUnsafe(`DROP OWNED BY "${role}"`);
        await prisma.$executeRawUnsafe(`DROP ROLE "${role}"`);
      }
    });
  },
);
