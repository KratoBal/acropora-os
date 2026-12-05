import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import { AQUARIUM_DOCUMENT_ROLES } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";
import { OwnedDocumentsRepository } from "../documents/owned-documents.repository.js";
import { OwnedDocumentsService } from "../documents/owned-documents.service.js";

/**
 * THE AQUARIUM'S DOCUMENTS IN THE DATABASE (task t-20261204-dokumodell-tar, step 2, the aquarium slice).
 *
 *   1. every aquarium role gets its class from `document_retention_class_for` (HOST_LIFETIME), so a delete from the aquarium
 *      page takes the document and its file, the same as an asset's photo
 *   2. an aquarium that still has documents is not deleted; one without documents is, also by a role with no right on the links
 *      (the ReefClub role deletes aquariums)
 *
 * The route gates (detail before reads, writable before writes) are the controller spec's.
 */
const gate = integrationDatabaseGate(process.env);

const PREFIX = "AQDOC-INT-";
const PDF = Buffer.from("%PDF-1.4\n% aquarium document test\n%%EOF\n");

describe("A medence dokumentumai", { skip: gate.mode === "skip" }, () => {
  const suffix = `${Date.now() % 1_000_000}`;
  const service = new OwnedDocumentsService(
    new OwnedDocumentsRepository(),
    new InMemoryDocumentStore(),
    false, // the inline path: no volume in this suite
  );
  let aquariumId = "";
  let userId = "";

  async function cleanUp() {
    await prisma.document.deleteMany({
      where: { fileName: { startsWith: PREFIX } },
    });
    await prisma.aquarium.deleteMany({
      where: { aquariumNumber: { startsWith: PREFIX } },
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
          displayName: "Medence dokumentum teszt",
          role: "ADMIN",
        },
      })
    ).id;
    aquariumId = (
      await prisma.aquarium.create({
        data: {
          aquariumNumber: `${PREFIX}${suffix}`,
          name: "Medence dokumentum teszt",
          ownershipType: "OWN",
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
        nev: "a suite medenceje bent maradt",
        darab: await prisma.aquarium.count({
          where: { aquariumNumber: { startsWith: PREFIX } },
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

  it("minden medence-szerep HOST_LIFETIME osztalyt kap, es a lap torlese viszi a dokumentumot", async () => {
    const owner = { ownerType: "AQUARIUM" as const, ownerId: aquariumId };
    for (const role of AQUARIUM_DOCUMENT_ROLES) {
      const { id } = await service.upload(
        owner,
        role,
        {
          originalname: `${PREFIX}${role}.pdf`,
          mimetype: "application/pdf",
          buffer: PDF,
        } as Express.Multer.File,
        userId,
      );
      const row = await prisma.document.findUniqueOrThrow({
        where: { id },
        select: { retentionClass: true },
      });
      assert.equal(row.retentionClass, "HOST_LIFETIME", role);
      assert.deepEqual(await service.unlink(owner, id), {
        removed: true,
        documentDeleted: true,
      });
    }
  });

  it("a dokumentummal biro medence torlese elutasitva, a linkek maradnak", async () => {
    const owner = { ownerType: "AQUARIUM" as const, ownerId: aquariumId };
    const { id } = await service.upload(
      owner,
      "ICP_RESULT",
      {
        originalname: `${PREFIX}marad.pdf`,
        mimetype: "application/pdf",
        buffer: PDF,
      } as Express.Multer.File,
      userId,
    );
    await assert.rejects(
      prisma.aquarium.delete({ where: { id: aquariumId } }),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes(
          `aquarium ${aquariumId} still has 1 document link(s)`,
        ),
    );
    assert.equal(
      await prisma.documentLink.count({
        where: { ownerType: "AQUARIUM", ownerId: aquariumId },
      }),
      1,
    );
    // after its documents go, the aquarium can go
    await service.unlink(owner, id);
    await prisma.aquarium.delete({ where: { id: aquariumId } });
  });

  /**
   * THE REEFCLUB ROLE DELETES AQUARIUMS AND HAS NO RIGHT ON THE LINKS. The guard runs as its owner (SECURITY DEFINER); without
   * that, the count would fail for every caller like it, links or not, and a ReefClub customer could not remove an aquarium. A
   * role made for the run, with exactly the rights that delete needs.
   */
  it("egy dokumentum-jog nelkuli szerep (mint a ReefClub) torolhet link nelkuli medencet", async () => {
    const role = `aqdoc_int_${suffix}`;
    const id = (
      await prisma.aquarium.create({
        data: {
          aquariumNumber: `${PREFIX}${suffix}-szerep`,
          name: "Szerep teszt",
          ownershipType: "OWN",
        },
        select: { id: true },
      })
    ).id;
    await prisma.$executeRawUnsafe(`CREATE ROLE "${role}" NOLOGIN`);
    try {
      await prisma.$executeRawUnsafe(
        `GRANT USAGE ON SCHEMA public TO "${role}"`,
      );
      await prisma.$executeRawUnsafe(
        `GRANT SELECT, DELETE ON "Aquarium" TO "${role}"`,
      );
      await prisma.$transaction([
        prisma.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`),
        prisma.$executeRawUnsafe(`DELETE FROM "Aquarium" WHERE "id" = $1`, id),
      ]);
      assert.equal(await prisma.aquarium.count({ where: { id } }), 0);
    } finally {
      await prisma.aquarium.deleteMany({ where: { id } });
      await prisma.$executeRawUnsafe(`DROP OWNED BY "${role}"`);
      await prisma.$executeRawUnsafe(`DROP ROLE "${role}"`);
    }
  });
});
