import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { nincsMaradek } from "../common/takaritas-leltar.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import {
  ProductRepository,
  WebshopRuleConflict,
} from "./product.repository.js";

const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

/**
 * A HELYI TERMÉK WEBSHOP-KAPCSOLÓI, VALÓDI ADATBÁZISON (kártya 94f8e5d0, S1, acrobot 71091).
 *
 * Miért integrációs teszt: a szabály tiszta függvény, de a TÉNYEIT (aktív változat, ár, ÁFA, kép, elsődleges kategória, webshop-slug, Medusa-kötés) Prisma-kérdések adják, és egy hamis tranzakció
 * csak azt méri, hogy a kérdés ELINDUL, nem azt, hogy egy valódi sorra a jó választ adja.
 *
 * A KONTROLLOK NEM DÍSZEK: a teljes termék vásárolhatóvá tétele sikerül (enélkül a tiltások bármitől jöhetnének), és egy MÁSIK termék Medusa-kötése nem érinti az első kizárását (a kérdés a termékre
 * szűr, nem az egész táblára).
 */
const PREFIX = `webshop-rules-${Date.now()}`;
const CATEGORY = `${PREFIX}-cat`;
const STORE_CATEGORY = `${PREFIX}-scat`;
const INACTIVE_STORE_CATEGORY = `${PREFIX}-scat-off`;

let sequence = 0;

interface Shape {
  excluded?: boolean;
  price?: boolean;
  vat?: boolean;
  image?: boolean;
  /** van elsődleges WEBSHOP-kategóriája (S2c: ez az előfeltétel) */
  category?: boolean;
  /** a csali: csak a belső (UNAS-fa szerinti) elsődleges kategóriája van, webshop-kategóriája nincs */
  internalCategory?: boolean;
  /** a másik csali: van webshop-kategóriája, de NEM elsődleges */
  storeNonPrimary?: boolean;
  /** a harmadik csali: van elsődleges webshop-kategóriája, de az INAKTÍV (a vetítés kihagyná) */
  storeInactive?: boolean;
  slug?: boolean;
  activeVariant?: boolean;
  origin?: "LOCAL" | "UNAS";
  catalogAuthority?: "ACROPORA" | "UNAS";
  sellable?: boolean;
}

/** Egy termék; alapból a teljes, vásárolhatóvá tehető helyi termék, és minden hiány egy kapcsolóval kérhető. */
async function newProduct(shape: Shape = {}) {
  sequence += 1;
  const id = `${PREFIX}-p${sequence}`;
  const {
    excluded = false,
    price = true,
    vat = true,
    image = true,
    category = true,
    internalCategory = false,
    storeNonPrimary = false,
    storeInactive = false,
    slug = true,
    activeVariant = true,
    origin = "LOCAL",
    catalogAuthority = "ACROPORA",
    sellable = false,
  } = shape;
  await prisma.product.create({
    data: {
      id,
      name: `${PREFIX} termék ${sequence}`,
      origin,
      catalogAuthority,
      webshopExcluded: excluded,
      webshopSellable: sellable,
      variants: {
        create: {
          sku: `${PREFIX}-sku${sequence}`,
          unit: "db",
          isActive: activeVariant,
          ...(price
            ? {
                sellingGrossPrice: new Prisma.Decimal(12990),
                sellingPriceCurrency: "HUF",
              }
            : {}),
          ...(vat ? { vatRate: new Prisma.Decimal(27) } : {}),
        },
      },
      ...(image
        ? {
            images: {
              create: { url: `https://x.test/${id}.jpg`, source: "TEST" },
            },
          }
        : {}),
      ...(category
        ? {
            storeCategories: {
              create: { storeCategoryId: STORE_CATEGORY, isPrimary: true },
            },
          }
        : {}),
      ...(storeInactive
        ? {
            storeCategories: {
              create: {
                storeCategoryId: INACTIVE_STORE_CATEGORY,
                isPrimary: true,
              },
            },
          }
        : {}),
      ...(storeNonPrimary
        ? {
            storeCategories: {
              create: { storeCategoryId: STORE_CATEGORY, isPrimary: false },
            },
          }
        : {}),
      ...(internalCategory
        ? {
            categories: {
              create: { categoryId: CATEGORY, isPrimary: true },
            },
          }
        : {}),
      ...(slug
        ? {
            channelListings: {
              create: { channel: "WEBSHOP", slug: `${id}-slug` },
            },
          }
        : {}),
    },
  });
  return id;
}

const repository = new ProductRepository();

/** A szabály kódja és üzenete, amelyikkel az írás elakad; `null`, ha átment. */
async function refusalOf(
  run: () => Promise<unknown>,
): Promise<{ code: string; detail: string } | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (error instanceof WebshopRuleConflict)
      return { code: error.code, detail: error.detail };
    throw error;
  }
}

const makeSellable = (id: string) =>
  repository.update(id, { webshopSellable: true });

const storedFlags = (id: string) =>
  prisma.product.findUnique({
    where: { id },
    select: { webshopSellable: true, webshopExcluded: true },
  });

describe(
  "A helyi termék webshop-kapcsolói, valódi adatbázison",
  { skip: !runIntegration },
  () => {
    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await prisma.category.create({
        data: { id: CATEGORY, name: `${PREFIX} kategória`, slug: CATEGORY },
      });
      await prisma.storeCategory.create({
        data: {
          id: INACTIVE_STORE_CATEGORY,
          name: `${PREFIX} inaktív webshop-kategória`,
          slug: INACTIVE_STORE_CATEGORY,
          isActive: false,
        },
      });
      await prisma.storeCategory.create({
        data: {
          id: STORE_CATEGORY,
          name: `${PREFIX} webshop-kategória`,
          slug: STORE_CATEGORY,
        },
      });
      // A CSALIK: aktív, de ár, ÁFA, kép, kategória és slug nélküli termékek, MINDEN teszt előtt. Egy teljes termék csak akkor tehető vásárolhatóvá, ha a tények kérdései a termék saját sorára
      // szűrnek: ha egy kérdés az egész táblán számolna, a csalik hiányát a teljes termékre is rámondaná.
      await newProduct({
        price: false,
        vat: false,
        image: false,
        category: false,
        slug: false,
      });
      await newProduct({ price: false, vat: false, activeVariant: false });
    });

    after(async () => {
      await prisma.externalReference.deleteMany({
        where: { entityId: { startsWith: PREFIX } },
      });
      await prisma.domainEvent.deleteMany({
        where: { aggregateId: { startsWith: PREFIX } },
      });
      await prisma.product.deleteMany({
        where: { id: { startsWith: PREFIX } },
      });
      await prisma.category.deleteMany({ where: { id: CATEGORY } });
      await prisma.storeCategory.deleteMany({
        where: { id: { in: [STORE_CATEGORY, INACTIVE_STORE_CATEGORY] } },
      });
      nincsMaradek([
        {
          nev: "a suite terméke a takarítás után",
          darab: await prisma.product.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite Medusa-kötése a takarítás után",
          darab: await prisma.externalReference.count({
            where: { entityId: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite kategóriája a takarítás után",
          darab: await prisma.category.count({ where: { id: CATEGORY } }),
        },
        {
          nev: "a suite webshop-kategóriája a takarítás után",
          darab: await prisma.storeCategory.count({
            where: { id: STORE_CATEGORY },
          }),
        },
        {
          nev: "a suite domain eseménye a takarítás után",
          darab: await prisma.domainEvent.count({
            where: { aggregateId: { startsWith: PREFIX } },
          }),
        },
      ]);
      await prisma.$disconnect();
    });

    it("control: a complete local product becomes purchasable next to incomplete ones, and the flag is stored", async () => {
      const id = await newProduct();
      assert.equal(await refusalOf(() => makeSellable(id)), null);
      assert.equal((await storedFlags(id))?.webshopSellable, true);
    });

    it("refuses each missing precondition on its own, names it, and writes nothing", async () => {
      const cases: Array<[Shape, string]> = [
        [{ excluded: true }, "ki van zárva"],
        [{ price: false }, "eladási ár"],
        [{ vat: false }, "ÁFA-kulcs"],
        [{ image: false }, "képe"],
        [{ category: false }, "webshop-kategóriája"],
        // a csali: a belső elsődleges kategória megvan, a webshop-kategória nincs: ez NEM elég (S2c)
        [{ category: false, internalCategory: true }, "webshop-kategóriája"],
        // a harmadik csali: az elsődleges webshop-kategória inaktív (a vetítés kihagyná): ez sem elég
        [{ category: false, storeInactive: true }, "webshop-kategóriája"],
        // a másik csali: van webshop-kategóriája, de nem elsődleges: ez sem elég
        [{ category: false, storeNonPrimary: true }, "webshop-kategóriája"],
        [{ slug: false }, "slugja"],
        [{ activeVariant: false }, "aktív változata"],
      ];
      for (const [shape, part] of cases) {
        const id = await newProduct(shape);
        const refusal = await refusalOf(() => makeSellable(id));
        assert.equal(refusal?.code, "NOT_READY", JSON.stringify(shape));
        assert.ok(
          refusal?.detail.includes(part),
          `${JSON.stringify(shape)}: ${refusal?.detail}`,
        );
        assert.equal(
          (await storedFlags(id))?.webshopSellable,
          false,
          JSON.stringify(shape),
        );
      }
    });

    it("names every missing precondition at once", async () => {
      const id = await newProduct({
        price: false,
        image: false,
        category: false,
        slug: false,
      });
      const refusal = await refusalOf(() => makeSellable(id));
      for (const part of [
        "eladási ár",
        "képe",
        "webshop-kategóriája",
        "slugja",
      ])
        assert.ok(
          refusal?.detail.includes(part),
          `${part}: ${refusal?.detail}`,
        );
    });

    it("does not tighten a UNAS-owned or a taken-over product, and does not ask again about a flag already on", async () => {
      const empty = {
        excluded: true,
        price: false,
        vat: false,
        image: false,
        category: false,
        slug: false,
        activeVariant: false,
      };
      for (const shape of [
        { ...empty, origin: "UNAS", catalogAuthority: "UNAS" },
        { ...empty, origin: "UNAS" },
        { ...empty, sellable: true },
      ] as Shape[]) {
        const id = await newProduct(shape);
        assert.equal(
          await refusalOf(() => makeSellable(id)),
          null,
          JSON.stringify(shape),
        );
        assert.equal((await storedFlags(id))?.webshopSellable, true);
      }
    });

    it("takes a product onto the webshop and writes the event once, and the same state again writes nothing", async () => {
      const id = await newProduct({ excluded: true });
      assert.equal(
        await refusalOf(() =>
          repository.setWebshopExcluded(id, false, undefined),
        ),
        null,
      );
      assert.equal((await storedFlags(id))?.webshopExcluded, false);
      await repository.setWebshopExcluded(id, false, undefined);
      assert.equal(
        await prisma.domainEvent.count({
          where: { aggregateId: id, eventType: "product.webshop-excluded.set" },
        }),
        1,
      );
    });

    it("excludes a clean product, and refuses the exclusion of a purchasable or an already projected one", async () => {
      const clean = await newProduct();
      assert.equal(
        await refusalOf(() => repository.setWebshopExcluded(clean, true)),
        null,
      );
      assert.equal((await storedFlags(clean))?.webshopExcluded, true);

      const sellable = await newProduct({ sellable: true });
      assert.equal(
        (await refusalOf(() => repository.setWebshopExcluded(sellable, true)))
          ?.code,
        "SELLABLE",
      );
      assert.equal((await storedFlags(sellable))?.webshopExcluded, false);

      const linked = await newProduct();
      await prisma.externalReference.create({
        data: {
          system: "MEDUSA",
          entityType: "Product",
          entityId: linked,
          externalId: `${PREFIX}-prod-${linked}`,
        },
      });
      assert.equal(
        (await refusalOf(() => repository.setWebshopExcluded(linked, true)))
          ?.code,
        "LINKED",
      );
      assert.equal((await storedFlags(linked))?.webshopExcluded, false);
    });

    it("looks only at the product's own Medusa link: another product's link changes nothing", async () => {
      const other = await newProduct();
      await prisma.externalReference.create({
        data: {
          system: "MEDUSA",
          entityType: "Product",
          entityId: other,
          externalId: `${PREFIX}-prod-${other}`,
        },
      });
      const mine = await newProduct();
      assert.equal(
        await refusalOf(() => repository.setWebshopExcluded(mine, true)),
        null,
      );
    });

    it("refuses a UNAS-owned and a taken-over product", async () => {
      for (const shape of [
        { origin: "UNAS", catalogAuthority: "UNAS" },
        { origin: "UNAS", catalogAuthority: "ACROPORA" },
      ] as Shape[]) {
        const id = await newProduct({ ...shape, excluded: true });
        assert.equal(
          (await refusalOf(() => repository.setWebshopExcluded(id, false)))
            ?.code,
          "NOT_LOCAL",
          JSON.stringify(shape),
        );
        assert.equal((await storedFlags(id))?.webshopExcluded, true);
      }
    });
  },
);
