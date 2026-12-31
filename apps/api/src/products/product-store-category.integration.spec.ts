import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { nincsMaradek } from "../common/takaritas-leltar.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { ProductStoreCategoryRepository } from "./product-store-category.repository.js";
import { ProductStoreCategoryService } from "./product-store-category.service.js";

const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

/**
 * A TERMÉK WEBSHOP-KATEGÓRIÁI VALÓDI ADATBÁZISON (kártya 94f8e5d0, S2b). MI PIROSÍT: ha a csere nem törölné a régi sorokat; ha az elsődleges nem a jelölt lenne; ha UNAS-termékre írna; ha az inaktív vagy ismeretlen
 * kategória sort hagyna; ha a termék `updatedAt`-ja nem mozdulna (a vetítés esedékesség-vizsgálata a kategória-sorokat nem látja); ha nem lenne naplósor; ha a hibás kérés félig írna (a régi sorok eltűnnének);
 * ha az üres lista nem törölne; ha a fa címkéje a szülő nélkül jönne.
 */
const PREFIX = `skat-${Date.now()}`;
const ids = {
  local: `${PREFIX}-local`,
  unas: `${PREFIX}-unas`,
  sellable: `${PREFIX}-sellable`,
  root: `${PREFIX}-root`,
  kid: `${PREFIX}-kid`,
  other: `${PREFIX}-other`,
  off: `${PREFIX}-off`,
};

describe(
  "A termék webshop-kategóriái, valódi adatbázison",
  { skip: !runIntegration },
  () => {
    let actorId = "";
    const service = () =>
      new ProductStoreCategoryService(new ProductStoreCategoryRepository());
    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      actorId = (
        await prisma.user.create({
          data: {
            email: `${PREFIX}@example.invalid`,
            displayName: `${PREFIX} kolléga`,
            role: "OWNER",
          },
          select: { id: true },
        })
      ).id;
      await prisma.storeCategory.create({
        data: { id: ids.root, name: "Akvarisztika", slug: `${PREFIX}-root` },
      });
      await prisma.storeCategory.create({
        data: {
          id: ids.kid,
          parentId: ids.root,
          name: "Vízkezelés",
          slug: `${PREFIX}-kid`,
        },
      });
      await prisma.storeCategory.create({
        data: { id: ids.other, name: "Haltáp", slug: `${PREFIX}-other` },
      });
      await prisma.storeCategory.create({
        data: {
          id: ids.off,
          name: "Kivezetett",
          slug: `${PREFIX}-off`,
          isActive: false,
        },
      });
      await prisma.product.create({
        data: {
          id: ids.local,
          name: `${PREFIX} helyi`,
          origin: "LOCAL",
          catalogAuthority: "ACROPORA",
        },
      });
      await prisma.product.create({
        data: {
          id: ids.sellable,
          name: `${PREFIX} vásárolható`,
          origin: "LOCAL",
          catalogAuthority: "ACROPORA",
          webshopExcluded: false,
          webshopSellable: true,
          storeCategories: {
            create: { storeCategoryId: ids.root, isPrimary: true },
          },
        },
      });
      await prisma.product.create({
        data: {
          id: ids.unas,
          name: `${PREFIX} unas`,
          origin: "UNAS",
          catalogAuthority: "UNAS",
        },
      });
    });
    after(async () => {
      await prisma.product.deleteMany({
        where: { id: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({
        where: { email: `${PREFIX}@example.invalid` },
      });
      await prisma.storeCategory.deleteMany({
        where: { id: { startsWith: PREFIX } },
      });
      await prisma.auditLog.deleteMany({
        where: {
          action: "product.store-categories.set",
          entityId: { startsWith: PREFIX },
        },
      });
      await prisma.domainEvent.deleteMany({
        where: {
          eventType: "product.store-categories.set",
          aggregateId: { startsWith: PREFIX },
        },
      });
      nincsMaradek([
        {
          nev: "a suite kategóriái a takarítás után",
          darab: await prisma.storeCategory.count({
            where: { id: { startsWith: PREFIX } },
          }),
        },
      ]);
    });

    it("the options carry the whole path as the label", async () => {
      const options = (await service().options()).filter((row) =>
        row.id.startsWith(PREFIX),
      );
      assert.equal(
        options.find((row) => row.id === ids.kid)?.label,
        "Akvarisztika › Vízkezelés",
      );
      assert.equal(
        options.find((row) => row.id === ids.root)?.label,
        "Akvarisztika",
      );
    });

    it("a local product gets its categories, the primary first, with an audit row and a moved updatedAt", async () => {
      const before = (
        await prisma.product.findUniqueOrThrow({ where: { id: ids.local } })
      ).updatedAt;
      const saved = await service().set(
        ids.local,
        [
          { storeCategoryId: ids.other, isPrimary: false },
          { storeCategoryId: ids.kid, isPrimary: true },
        ],
        actorId,
      );
      assert.equal(saved.editable, true);
      assert.deepEqual(
        saved.assignments.map((row) => [
          row.storeCategoryId,
          row.isPrimary,
          row.label,
        ]),
        [
          [ids.kid, true, "Akvarisztika › Vízkezelés"],
          [ids.other, false, "Haltáp"],
        ],
      );
      const after = (
        await prisma.product.findUniqueOrThrow({ where: { id: ids.local } })
      ).updatedAt;
      assert.ok(after > before, "a termék updatedAt-ja mozdult");
      assert.equal(
        await prisma.auditLog.count({
          where: {
            action: "product.store-categories.set",
            entityId: ids.local,
          },
        }),
        1,
      );
    });

    it("a second save replaces the list; a refused one leaves the old rows; the empty list clears", async () => {
      await service().set(
        ids.local,
        [{ storeCategoryId: ids.root, isPrimary: true }],
        actorId,
      );
      let rows = await prisma.storeCategoryProduct.findMany({
        where: { productId: ids.local },
      });
      assert.deepEqual(
        rows.map((row) => row.storeCategoryId),
        [ids.root],
      );

      await assert.rejects(
        service().set(
          ids.local,
          [{ storeCategoryId: ids.off, isPrimary: true }],
          actorId,
        ),
        /inaktív/,
      );
      await assert.rejects(
        service().set(
          ids.local,
          [{ storeCategoryId: `${PREFIX}-nincs`, isPrimary: true }],
          actorId,
        ),
        /nincs a kategóriafában/,
      );
      rows = await prisma.storeCategoryProduct.findMany({
        where: { productId: ids.local },
      });
      assert.deepEqual(
        rows.map((row) => row.storeCategoryId),
        [ids.root],
        "a elutasított kérés után a régi sor megvan",
      );

      const cleared = await service().set(ids.local, [], actorId);
      assert.deepEqual(cleared.assignments, []);
      assert.equal(
        await prisma.storeCategoryProduct.count({
          where: { productId: ids.local },
        }),
        0,
      );
    });

    // A VÁSÁROLHATÓ TERMÉK NEM VESZÍTHETI EL A WEBSHOP-KATEGÓRIÁJÁT (barracuda 71396). MI PIROSÍT: ha az üres lista a vásárolható terméknél átmenne; ha a csere másik kategóriára is tiltott lenne; ha a tiltás
    // a nem vásárolható termékre is szólna; ha a refusal után a régi sor eltűnne.
    it("a purchasable product cannot be left without a category, but can switch to another one; a non-purchasable one can be cleared", async () => {
      await assert.rejects(
        service().set(ids.sellable, [], actorId),
        /nem maradhat webshop-kategória nélkül/,
      );
      assert.equal(
        await prisma.storeCategoryProduct.count({
          where: { productId: ids.sellable },
        }),
        1,
        "a régi sor megvan",
      );
      const switched = await service().set(
        ids.sellable,
        [{ storeCategoryId: ids.other, isPrimary: true }],
        actorId,
      );
      assert.deepEqual(
        switched.assignments.map((row) => row.storeCategoryId),
        [ids.other],
      );
      // a nem vásárolható helyi termék üresre állítható (a fenti "clears" teszt ugyanezt méri)
      const free = await service().set(ids.local, [], actorId);
      assert.deepEqual(free.assignments, []);
    });

    it("a UNAS-owned product's categories are editable too (task os-webshop-kategoria-felulir); an unknown product is 404", async () => {
      const before = await service().get(ids.unas);
      assert.equal(before.editable, true);
      const saved = await service().set(
        ids.unas,
        [{ storeCategoryId: ids.root, isPrimary: true }],
        actorId,
      );
      assert.deepEqual(
        saved.assignments.map((row) => [row.storeCategoryId, row.isPrimary]),
        [[ids.root, true]],
      );
      assert.equal(
        await prisma.storeCategoryProduct.count({
          where: { productId: ids.unas },
        }),
        1,
      );
      await assert.rejects(
        service().set(
          `${PREFIX}-nincs`,
          [{ storeCategoryId: ids.root, isPrimary: true }],
          actorId,
        ),
        /nem található/,
      );
    });
  },
);
