import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";
import { OwnedDocumentsRepository } from "../documents/owned-documents.repository.js";
import { OwnedDocumentsService } from "../documents/owned-documents.service.js";

/**
 * THE PHOTOS OF A SOURCING ITEM IN THE DATABASE (task beszerzes-kep).
 *
 *   1. the new owner type is in the enum, and a PHOTO gets HOST_LIFETIME from `document_retention_class_for`; so unlinking the last
 *      link takes the document with it
 *   2. the request's photo list is one read over its items, and each photo says whose it is; another item's photo is not in it
 *   3. an item that still has photos is not deleted by the database, not even through its request's cascade (the backstop); once the
 *      photos are gone, the request goes
 *
 * The route gates (the item's door before the store, no PDF) are the controller spec's.
 */
const gate = integrationDatabaseGate(process.env);

const PREFIX = "SRCPHOTO-INT-";
// a JPEG's signature is enough for the intake's check; the thumbnail of a broken JPEG is skipped with a warning, not an error
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

describe("A megkereses tetelenek kepei", { skip: gate.mode === "skip" }, () => {
  const suffix = `${Date.now() % 1_000_000}`;
  const service = new OwnedDocumentsService(
    new OwnedDocumentsRepository(),
    new InMemoryDocumentStore(),
    false, // the inline path: no volume in this suite
  );
  let userId = "";

  async function cleanUp() {
    await prisma.document.deleteMany({
      where: { fileName: { startsWith: PREFIX } },
    });
    await prisma.sourcingRequest.deleteMany({
      where: { contactName: { startsWith: PREFIX } },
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
          displayName: "Megkereses kep teszt",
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
        nev: "a suite megkeresesei bent maradtak",
        darab: await prisma.sourcingRequest.count({
          where: { contactName: { startsWith: PREFIX } },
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

  /** A request with two items; their ids in position order. */
  const request = async (name: string) => {
    const created = await prisma.sourcingRequest.create({
      data: {
        contactName: `${PREFIX}${name}`,
        channel: "PHONE",
        items: {
          create: [
            { position: 1, description: "Zoanthus", quantity: 3 },
            { position: 2, description: "Kitalalt so 25 kg" },
          ],
        },
      },
      select: {
        id: true,
        items: { select: { id: true }, orderBy: { position: "asc" } },
      },
    });
    return {
      id: created.id,
      items: created.items.map((item) => item.id) as [string, string],
    };
  };
  const owner = (itemId: string) =>
    ({ ownerType: "SOURCING_REQUEST_ITEM", ownerId: itemId }) as const;
  const upload = (itemId: string, name: string) =>
    service.upload(
      owner(itemId),
      "PHOTO",
      {
        originalname: `${PREFIX}${name}.jpg`,
        mimetype: "image/jpeg",
        buffer: JPEG,
      } as Express.Multer.File,
      userId,
    );

  it("a PHOTO a tetel eletere szol, es az utolso leválasztással a dokumentum is megy", async () => {
    const { items } = await request("osztaly");
    const photo = await upload(items[0], "osztaly");
    const row = await prisma.document.findUniqueOrThrow({
      where: { id: photo.id },
      select: { retentionClass: true },
    });
    assert.equal(row.retentionClass, "HOST_LIFETIME");

    const result = await service.unlink(owner(items[0]), photo.id);
    assert.deepEqual(result, { removed: true, documentDeleted: true });
    assert.equal(await prisma.document.count({ where: { id: photo.id } }), 0);
  });

  it("a keres kepei egy olvasassal jonnek, mindegyik a sajat tetelevel, masik keres kepe nelkul", async () => {
    const first = await request("lista-1");
    const other = await request("lista-2");
    const a = await upload(first.items[1], "lista-a");
    const b = await upload(first.items[0], "lista-b");
    const foreign = await upload(other.items[0], "lista-idegen");

    const photos = await service.listMany("SOURCING_REQUEST_ITEM", first.items);
    assert.deepEqual(
      photos.map((photo) => [photo.id, photo.ownerId]).sort(),
      [
        [a.id, first.items[1]],
        [b.id, first.items[0]],
      ].sort(),
    );
    assert.ok(!photos.some((photo) => photo.id === foreign.id));
    assert.deepEqual(await service.listMany("SOURCING_REQUEST_ITEM", []), []);
  });

  it("a kepes tetel nem torolheto, a keres kaszkadjan at sem; a kep levalasztasa utan a keres megy", async () => {
    const { id, items } = await request("torles");
    const photo = await upload(items[1], "torles");

    await assert.rejects(
      prisma.sourcingRequest.delete({ where: { id } }),
      /still has 1 document link/,
    );
    assert.equal(await prisma.sourcingRequest.count({ where: { id } }), 1);
    assert.equal(
      await prisma.sourcingRequestItem.count({
        where: { sourcingRequestId: id },
      }),
      2,
    );

    await service.unlink(owner(items[1]), photo.id);
    await prisma.sourcingRequest.delete({ where: { id } });
    assert.equal(await prisma.sourcingRequest.count({ where: { id } }), 0);
  });
});
