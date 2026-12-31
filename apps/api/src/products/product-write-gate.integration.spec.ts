import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { nincsMaradek } from "../common/takaritas-leltar.js";

import { ConflictException } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { ProductRepository } from "./product.repository.js";
import { ProductService } from "./product.service.js";

// This suite writes and deletes rows, so it runs only against a database named
// for testing; see integrationDatabaseGate.
const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

/**
 * A szerver oldali írási határ, méréssel.
 *
 * A kérdés nem az, hogy a képernyő felkínálja-e a szerkesztést, hanem hogy a
 * szerver megengedi-e. Ezért ez a suite a SZOLGÁLTATÁST hívja, nem a felületet,
 * és minden állítást az ADATBÁZISBÓL igazol vissza: egy elutasított hívás után
 * nem elég, hogy hibát kaptunk, azt is meg kell nézni, hogy tényleg nem
 * változott semmi.
 */

const PREFIX = `write-gate-${Date.now()}`;

async function makeProduct(
  authority: "UNAS" | "ACROPORA" | null,
  categoryId: string,
) {
  return prisma.product.create({
    data: {
      name: `${PREFIX} eredeti név`,
      description: "eredeti leírás",
      descriptionLong: "eredeti hosszú leírás",
      type: "PHYSICAL",
      origin: "UNAS",
      catalogAuthority: authority,
      mirrorSource: "UNAS",
      mirrorState: "ACTIVE",
      rawSourceHash: "eredeti-hash",
      categoryId,
      categories: {
        create: { categoryId, isPrimary: true, source: "UNAS" },
      },
    },
  });
}

/**
 * Csak a saját sorait takarítja, névelőtag szerint. Egy `deleteMany()`, ami
 * típusra szűr, idegen sorokra is illeszkedne.
 */
async function cleanup() {
  const products = await prisma.product.findMany({
    where: { name: { startsWith: PREFIX } },
    select: { id: true },
  });
  const ids = products.map((product) => product.id);
  if (ids.length) {
    await prisma.productCategory.deleteMany({
      where: { productId: { in: ids } },
    });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
  }
  await prisma.category.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } });
}

describe(
  "Product master write gate integration",
  { skip: !runIntegration },
  () => {
    const service = new ProductService(new ProductRepository());
    let firstCategoryId: string;
    let secondCategoryId: string;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await cleanup();
      const first = await prisma.category.create({
        data: { name: `${PREFIX} első`, slug: `${PREFIX}-elso` },
      });
      const second = await prisma.category.create({
        data: { name: `${PREFIX} második`, slug: `${PREFIX}-masodik` },
      });
      firstCategoryId = first.id;
      secondCategoryId = second.id;
    });

    after(async () => {
      await cleanup();
      /**
       * ES A TAKARITAS EREDMENYET MEG IS MERJUK. A `cleanup` a termek-lista
       * URESSEGEKOR kihagyja a sajat belso blokkjat, es minden `deleteMany`
       * nulla sorra is sikeres -- vagyis a kihagyas es a tiszta futas
       * megkulonboztethetetlen.
       *
       * A TERMEKEK NEV SZERINT, nem a lista szerint, amibol a torles dolgozik:
       * ugyanarra a listara szamolva az allitas ures listanal is zold lenne,
       * tehat epp a kihagyast nem latna.
       *
       * A `ProductCategory` NEM SZEREPEL: MINDKET oldala (`productId` es
       * `categoryId`) `Cascade`, tehat sem a termek, sem a kategoria nem tud
       * ugy eltunni, hogy a kapcsolosor bent maradjon. A ket vegpont viszont
       * KULON all, ezert mindketto kap sajat szamlalot.
       */
      nincsMaradek([
        {
          nev: "a suite felhasznaloja bent maradt a takaritas utan",
          darab: await prisma.user.count({
            where: { email: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite termekei bent maradtak a takaritas utan",
          darab: await prisma.product.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite kategoriai bent maradtak a takaritas utan",
          darab: await prisma.category.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
      ]);
      await prisma.$disconnect();
    });

    /*
      WHAT THE SHOP SHOWS IN PLACE OF OUR TWO TEXTS, from real rows. What turns
      this red: the form staying silent while an approved text stands on the
      shop's page, or speaking when that text is a draft, only a meta
      description, switched off, or the product is still the old shop's or kept
      off the shop.
    */
    it("says when an approved text replaces ours on the shop", async () => {
      const product = await makeProduct("ACROPORA", firstCategoryId);
      const user = await prisma.user.create({
        data: {
          email: `${PREFIX}@example.invalid`,
          displayName: "Teszt",
          role: "VIEWER",
        },
      });
      const says = async (projection = "true") =>
        (
          await new ProductService(new ProductRepository(), {
            MEDUSA_PROJECT_KNOWLEDGE: projection,
          }).getProduct(product.id)
        ).shopShowsApprovedCopy;
      const copy = (block: "lead" | "metaDescription") =>
        prisma.productCopy.create({
          data: {
            productId: product.id,
            block,
            body: "Jóváhagyott szöveg.",
            status: "APPROVED",
            revision: 1,
            basedOn: {},
            editedById: user.id,
          },
        });
      assert.equal(await says(), false);
      await copy("metaDescription");
      assert.equal(await says(), false);
      const lead = await copy("lead");
      assert.equal(await says(), true);
      assert.equal(await says("false"), false);

      // not on the shop at all: no text of it stands there
      await prisma.product.update({
        where: { id: product.id },
        data: { webshopExcluded: true },
      });
      assert.equal(await says(), false);
      await prisma.product.update({
        where: { id: product.id },
        data: { webshopExcluded: false },
      });
      assert.equal(await says(), true);

      await prisma.product.update({
        where: { id: product.id },
        data: { catalogAuthority: "UNAS" },
      });
      assert.equal(await says(), false);
      await prisma.product.update({
        where: { id: product.id },
        data: { catalogAuthority: "ACROPORA" },
      });
      await prisma.productCopy.update({
        where: { id: lead.id },
        data: { status: "DRAFT" },
      });
      assert.equal(await says(), false);
    });

    /**
     * Az első állítás: a tiltás a szerveren áll. A hiba önmagában kevés lenne -
     * egy olyan szolgáltatás, ami hibát dob ÉS közben ír, ugyanezt a hibát
     * adná -, ezért az adatbázisból is visszaolvassuk mindegyik mezőt.
     */
    it("refuses every field on a webshop-owned product, and writes nothing", async () => {
      const product = await makeProduct("UNAS", firstCategoryId);

      await assert.rejects(
        service.updateProduct(product.id, {
          name: `${PREFIX} tiltott név`,
          description: "tiltott leírás",
          descriptionLong: "tiltott hosszú leírás",
          primaryCategoryId: secondCategoryId,
        }),
        (error: unknown) =>
          error instanceof ConflictException &&
          error.message === "PRODUCT_MANAGED_BY_UNAS",
      );

      const after = await prisma.product.findUniqueOrThrow({
        where: { id: product.id },
        select: {
          name: true,
          description: true,
          descriptionLong: true,
          categoryId: true,
        },
      });
      assert.equal(after.name, `${PREFIX} eredeti név`);
      assert.equal(after.description, "eredeti leírás");
      assert.equal(after.descriptionLong, "eredeti hosszú leírás");
      assert.equal(after.categoryId, firstCategoryId);

      const links = await prisma.productCategory.findMany({
        where: { productId: product.id },
        select: { categoryId: true, isPrimary: true, source: true },
      });
      assert.deepEqual(links, [
        { categoryId: firstCategoryId, isPrimary: true, source: "UNAS" },
      ]);
    });

    /**
     * A másik fele, és e nélkül a teszt egy olyan szolgáltatással is átmenne,
     * ami MINDENKINEK mindent tilt.
     */
    it("writes every field on a product we own", async () => {
      const product = await makeProduct("ACROPORA", firstCategoryId);

      await service.updateProduct(product.id, {
        name: `${PREFIX} új név`,
        description: "új leírás",
        descriptionLong: "új hosszú leírás",
        primaryCategoryId: secondCategoryId,
      });

      const after = await prisma.product.findUniqueOrThrow({
        where: { id: product.id },
        select: {
          name: true,
          description: true,
          descriptionLong: true,
          categoryId: true,
        },
      });
      assert.equal(after.name, `${PREFIX} új név`);
      assert.equal(after.description, "új leírás");
      assert.equal(after.descriptionLong, "új hosszú leírás");
      assert.equal(after.categoryId, secondCategoryId);
    });

    /**
     * A kategória KÉT reprezentációban él, és az előző kör megmutatta, hogy a
     * szinkron oldalon ez három külön írás. Itt azt mérjük, mi történik a
     * kapcsolatokkal, amikor a szerkesztés átsorol: a skalár és a kapcsolat
     * egyetértenek-e abban, MELYIK az elsődleges.
     */
    it("keeps the scalar and the links agreeing on which category is primary", async () => {
      const product = await makeProduct("ACROPORA", firstCategoryId);

      await service.updateProduct(product.id, {
        primaryCategoryId: secondCategoryId,
      });

      const after = await prisma.product.findUniqueOrThrow({
        where: { id: product.id },
        select: { categoryId: true },
      });
      const links = await prisma.productCategory.findMany({
        where: { productId: product.id },
        orderBy: { createdAt: "asc" },
        select: { categoryId: true, isPrimary: true, source: true },
      });

      const primary = links.filter((link) => link.isPrimary);
      assert.equal(
        primary.length,
        1,
        "pontosan egy elsődleges kapcsolat maradhat",
      );
      assert.equal(primary[0]?.categoryId, after.categoryId);
      assert.equal(primary[0]?.source, "MANUAL");

      // A MÉRÉS, ami a következő kört érinti: az előző elsődleges kapcsolat
      // NEM tűnik el, csak elveszti az elsődleges jelzőt. A képernyő ma minden
      // kapcsolatot badge-ként mutat, tehát egy átsorolt termék a régi
      // kategóriáját is mutatni fogja.
      assert.equal(links.length, 2);
      const previous = links.find(
        (link) => link.categoryId === firstCategoryId,
      );
      assert.equal(previous?.isPrimary, false);
      assert.equal(previous?.source, "UNAS");
    });

    /**
     * Feloldatlan gazda: nem tudjuk, kié a sor, tehát nem írjuk. Fail-closed,
     * és ugyanúgy az adatbázisból igazolva, mint a tiltott eset.
     */
    it("fails closed when the owner is unknown, and writes nothing", async () => {
      const product = await makeProduct(null, firstCategoryId);

      await assert.rejects(
        service.updateProduct(product.id, { name: `${PREFIX} tiltott név` }),
        (error: unknown) =>
          error instanceof ConflictException &&
          error.message === "PRODUCT_CATALOG_AUTHORITY_UNRESOLVED",
      );

      const after = await prisma.product.findUniqueOrThrow({
        where: { id: product.id },
        select: { name: true },
      });
      assert.equal(after.name, `${PREFIX} eredeti név`);
    });

    /**
     * A tükör-mezők nem ezen az úton íródnak. A HTTP réteg egy ismeretlen mezőt
     * már a kontroller előtt visszautasít (`whitelist` és
     * `forbidNonWhitelisted` a main.ts-ben), de az itt mért védelem ennél
     * erősebb: a tároló réteg NÉV SZERINT sorolja fel, mit ír, tehát akkor sem
     * írná őket, ha valahogy eljutnának idáig.
     */
    it("never writes mirror bookkeeping, even when it is handed one", async () => {
      const product = await makeProduct("ACROPORA", firstCategoryId);

      await service.updateProduct(product.id, {
        name: `${PREFIX} átírt név`,
        mirrorState: "MISSING",
        rawSourceHash: "hamisitott-hash",
        lastSyncedAt: new Date("2000-01-01T00:00:00.000Z"),
      } as never);

      const after = await prisma.product.findUniqueOrThrow({
        where: { id: product.id },
        select: {
          name: true,
          mirrorSource: true,
          mirrorState: true,
          rawSourceHash: true,
          lastSyncedAt: true,
        },
      });
      assert.equal(after.name, `${PREFIX} átírt név`);
      assert.equal(after.mirrorSource, "UNAS");
      assert.equal(after.mirrorState, "ACTIVE");
      assert.equal(after.rawSourceHash, "eredeti-hash");
      assert.equal(after.lastSyncedAt, null);
    });
  },
);
