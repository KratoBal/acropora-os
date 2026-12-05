import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import { PARTNER_DOCUMENT_ROLES } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";
import { OwnedDocumentsRepository } from "../documents/owned-documents.repository.js";
import { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import { buildPreview } from "../partner-merge/partner-merge.service.js";

/**
 * THE PARTNER'S (CUSTOMER'S) DOCUMENTS IN THE DATABASE (task t-20261204-dokumodell-tar, step 2, the partner slice).
 *
 *   1. each partner role gets its class from `document_retention_class_for`: the contract ACCOUNTING_8Y with its date filled by the database
 *      (the day it was stored plus eight years, c2), "other" HOST_LIFETIME; so unlinking the last link takes an "other" and leaves the contract
 *      without an owner, for the cleanup to judge
 *   2. a customer that still has documents is not physically deleted by the database (the backstop for the paths that do not ask: the partner
 *      migration's restore, the rental cleanup, the demo-data cleaner)
 *   3. the partner merge STOPS while the merged row has documents, and names the reason: it does not move them, and the merged row is archived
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
    const previewOf = (keptId: string, mergedId: string) =>
      prisma.$transaction((tx) => buildPreview(tx, keptId, mergedId));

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
     * THE MERGE STOPS. The merge moves every reference of the merged row to the kept one and ARCHIVES the merged row; it has no move for the shared
     * store's links, so a document left on the archived row would sit where nobody looks. The preview names the reason and cannot be executed; the
     * kept row's own documents do not matter. WHAT TURNS IT RED: a preview that does not count the documents (the merge would archive the row and
     * strand them), or one that counts the KEPT row's.
     */
    it("az összevonás előnézete megáll és megnevezi az okot, ha a megszűnő partnernek van dokumentuma; a megmaradóé nem számít", async () => {
      const kept = await customer();
      const merged = await customer();
      const free = await previewOf(kept, merged);
      assert.ok(
        !free.preview.blockers.some((text) => text.includes("dokumentum")),
        "a kiindulás: dokumentum nélkül nincs ilyen akadály",
      );

      await upload(kept, "CONTRACT", "megmarado");
      const keptOnly = await previewOf(kept, merged);
      assert.ok(
        !keptOnly.preview.blockers.some((text) => text.includes("dokumentum")),
        "a megmaradó sor dokumentuma nem akadály",
      );

      await upload(merged, "OTHER", "megszuno");
      const blocked = await previewOf(kept, merged);
      assert.ok(
        blocked.preview.blockers.some((text) =>
          text.includes("A megszűnő partnerhez 1 dokumentum tartozik"),
        ),
        blocked.preview.blockers.join(" | "),
      );
      assert.equal(blocked.preview.canExecute, false);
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
