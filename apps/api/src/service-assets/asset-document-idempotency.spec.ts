import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConflictException } from "@nestjs/common";
import { Prisma } from "@acropora/database";

import { belsosUser } from "../testing/scope-user.fixture.js";
import { InMemoryDocumentStore } from "./document-store/in-memory-document-store.js";
import { collectDocumentKeys } from "./document-store/document-store.js";
import { ServiceAssetsService } from "./service-assets.service.js";
import type { ServiceAssetsRepository } from "./service-assets.repository.js";

/*
  AZ ESZKÖZ-DOKUMENTUM FELTÖLTÉSE IDEMPOTENCIA-KULCCSAL (barracuda 63979, acrobot 63983). MI PIROSÍT: ha a sorból újraküldött feltöltés
  második sort hoz létre (a kulccsal a korábbinak kell visszajönnie, írás nélkül); ha egy másik eszköz vagy másik feltöltő kulcsa csendben
  átmegy; ha a kulcs nem kerül a sorra; ha két párhuzamos újraküldés vesztese hibát kap a nyertes sora helyett, vagy a tárolóban árva fájlt
  hagy.
*/
const ASSET = "asset-1";
const BELSOS = belsosUser();
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.from([1, 2, 3]),
]);
const kep = () =>
  ({
    mimetype: "image/jpeg",
    originalname: "lap.jpg",
    buffer: JPEG,
  }) as unknown as Express.Multer.File;

function service(
  overrides: Record<string, unknown>,
  store = new InMemoryDocumentStore(),
) {
  delete process.env.DOCUMENT_STORE_ROOT;
  return new ServiceAssetsService(
    {
      detail: async () => ({ id: ASSET }),
      documentBytesInUse: async () => 0,
      documentByClientOperationId: async () => null,
      ...overrides,
    } as unknown as ServiceAssetsRepository,
    store,
  );
}

describe("eszköz-dokumentum feltöltés kulccsal", () => {
  it("a kulcs a sorra kerül", async () => {
    const irasok: Record<string, unknown>[] = [];
    const s = service({
      addDocument: async (input: Record<string, unknown>) => {
        irasok.push(input);
        return { id: "doc-1" };
      },
    });
    await s.addDocument(
      ASSET,
      "PHOTO",
      kep(),
      BELSOS.id,
      BELSOS,
      null,
      null,
      "asph-1-abcdef",
    );
    assert.equal(irasok[0]!.clientOperationId, "asph-1-abcdef");
  });

  it("az újraküldés a korábbi sort kapja írás nélkül; más eszköz vagy más feltöltő kulcsára 409", async () => {
    const korabbi = { id: "doc-0" };
    let irasok = 0;
    const s = service({
      documentByClientOperationId: async () => ({
        assetId: ASSET,
        uploadedById: BELSOS.id,
        document: korabbi,
      }),
      addDocument: async () => {
        irasok += 1;
        return { id: "doc-2" };
      },
    });
    assert.equal(
      await s.addDocument(
        ASSET,
        "PHOTO",
        kep(),
        BELSOS.id,
        BELSOS,
        null,
        null,
        "asph-1-abcdef",
      ),
      korabbi,
    );
    assert.equal(irasok, 0);
    await assert.rejects(
      s.addDocument(
        "asset-2",
        "PHOTO",
        kep(),
        BELSOS.id,
        BELSOS,
        null,
        null,
        "asph-1-abcdef",
      ),
      ConflictException,
    );
    await assert.rejects(
      s.addDocument(
        ASSET,
        "PHOTO",
        kep(),
        "user-9",
        BELSOS,
        null,
        null,
        "asph-1-abcdef",
      ),
      ConflictException,
    );
  });

  it("párhuzamos újraküldés: a vesztes a nyertes sorát kapja, és nem hagy árva fájlt", async () => {
    process.env.DOCUMENT_STORE_ROOT = "/nem-hasznalt";
    const store = new InMemoryDocumentStore();
    const nyertes = { id: "doc-nyertes" };
    let kerdes = 0;
    const s = new ServiceAssetsService(
      {
        detail: async () => ({ id: ASSET }),
        documentBytesInUse: async () => 0,
        documentByClientOperationId: async () =>
          kerdes++ === 0
            ? null
            : { assetId: ASSET, uploadedById: BELSOS.id, document: nyertes },
        addDocument: async () => {
          throw new Prisma.PrismaClientKnownRequestError("unique", {
            code: "P2002",
            clientVersion: "test",
            meta: { target: ["clientOperationId"] },
          });
        },
      } as unknown as ServiceAssetsRepository,
      store,
    );
    try {
      assert.equal(
        await s.addDocument(
          ASSET,
          "PHOTO",
          kep(),
          BELSOS.id,
          BELSOS,
          null,
          null,
          "asph-1-abcdef",
        ),
        nyertes,
      );
    } finally {
      delete process.env.DOCUMENT_STORE_ROOT;
    }
    assert.deepEqual(await collectDocumentKeys(store.list()), []);
  });
});
