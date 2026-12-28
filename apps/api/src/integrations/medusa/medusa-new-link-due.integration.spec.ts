import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { productsNamingNewlyLinked } from "./medusa-new-link-due.js";
import { MedusaProductLinkRepository } from "./medusa-product-link.repository.js";

/*
  A PRODUCT THAT REACHES THE SHOP LATER JOINS THE LISTS THAT NAME IT (card ffeb7311), ON THE DATABASE, in the order it happens: the one that names (similar, accessory,
  package) went out while the named one was not in the shop, then the named one gets its link through the projection's own repository. What turns this red: the
  naming product not due then; still due after it went out again (it would go every round); due for a link that is older than its own last round.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "the products that name a newly linked one",
  { skip: gate.mode === "skip" },
  () => {
    const TAG = `UJKOTES-INT-${Date.now() % 1_000_000}`;
    const links = new MedusaProductLinkRepository();
    const ids: Record<string, string> = {};
    const all = () => Object.values(ids);
    const minutesAgo = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000);
    /** Only this test's products: the table may hold other rows. */
    const due = async (since = minutesAgo(60)) => {
      const found = await productsNamingNewlyLinked(prisma, since);
      return Object.entries(ids)
        .filter(([, id]) => found.includes(id))
        .map(([name]) => name)
        .sort();
    };
    const goesOut = (name: string, at: Date) =>
      links.link(ids[name]!, `${TAG}-${name}`, at);

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const make = async (
        name: string,
        extra: { isActive?: boolean; webshopExcluded?: boolean } = {},
      ) => {
        const { id } = await prisma.product.create({
          data: {
            name: `${TAG} ${name}`,
            type: "PHYSICAL",
            variants: { create: { sku: `${TAG}-${name}` } },
            ...extra,
          },
          select: { id: true },
        });
        ids[name] = id;
      };
      for (const name of ["named", "similar", "accessory", "package", "other"])
        await make(name);
      await make("inactive", { isActive: false });
      await make("excluded", { webshopExcluded: true });
      await prisma.productRelation.createMany({
        data: (
          [
            ["similar", "SIMILAR"],
            ["accessory", "ACCESSORY"],
            ["inactive", "SIMILAR"],
            ["excluded", "SIMILAR"],
          ] as const
        ).map(([name, relationType]) => ({
          sourceProductId: ids[name]!,
          targetProductId: ids.named!,
          relationType,
        })),
      });
      const components = await prisma.productVariant.findMany({
        where: { productId: { in: [ids.named!, ids.other!] } },
        select: { id: true },
        orderBy: { sku: "asc" },
      });
      await prisma.product.update({
        where: { id: ids.package! },
        data: {
          isPackage: true,
          packageComponents: {
            create: components.map((variant, position) => ({
              componentVariantId: variant.id,
              quantity: 1,
              position,
            })),
          },
        },
      });
    });

    const unlink = () =>
      prisma.externalReference.deleteMany({
        where: {
          system: "MEDUSA",
          entityType: "Product",
          entityId: { in: all() },
        },
      });
    beforeEach(unlink);

    after(async () => {
      await unlink();
      // the component rows first: a component's variant cannot be deleted while a package names it
      await prisma.productPackageComponent.deleteMany({
        where: { packageProductId: { in: all() } },
      });
      await prisma.product.deleteMany({ where: { id: { in: all() } } });
      nincsMaradek([
        {
          nev: "Product (a teszt termékei)",
          darab: await prisma.product.count({ where: { id: { in: all() } } }),
        },
        {
          nev: "ExternalReference (a teszt kötései)",
          darab: await prisma.externalReference.count({
            where: { externalId: { startsWith: TAG } },
          }),
        },
      ]);
    });

    it("they went out, then the named one got its link: due, and not any more once they went out again", async () => {
      for (const name of Object.keys(ids))
        if (name !== "named" && name !== "other")
          await goesOut(name, minutesAgo(10));
      assert.deepEqual(await due(), [], "nothing new is named yet");

      await goesOut("named", minutesAgo(5));
      assert.deepEqual(await due(), ["accessory", "package", "similar"]);

      await goesOut("similar", new Date());
      assert.deepEqual(await due(), ["accessory", "package"]);
      for (const name of ["accessory", "package"])
        await goesOut(name, new Date());
      assert.deepEqual(await due(), []);
      // the named one goes out again: its link is not new, nobody is due for it
      await goesOut("named", new Date());
      assert.deepEqual(await due(), []);
    });

    it("one run stamps the time it began: sent before the named one in the same run, still due", async () => {
      const began = new Date();
      await goesOut("similar", began);
      await goesOut("named", began);
      assert.deepEqual(await due(), ["similar"]);
    });

    it("two named ones get their links apart, and the later one counts", async () => {
      await goesOut("named", new Date());
      await new Promise((done) => setTimeout(done, 5));
      await goesOut("package", new Date());
      assert.deepEqual(await due(), []);
      await new Promise((done) => setTimeout(done, 5));
      await goesOut("other", new Date());
      assert.deepEqual(await due(), ["package"]);
    });

    it("one that never went out is not here, and a link older than the window is not new", async () => {
      await goesOut("named", new Date());
      assert.deepEqual(await due(), []);
      await goesOut("similar", minutesAgo(10));
      await goesOut("accessory", minutesAgo(10));
      await prisma.externalReference.updateMany({
        where: { externalId: `${TAG}-accessory` },
        data: { lastSyncedAt: null },
      });
      assert.deepEqual(await due(), ["similar"]);
      assert.deepEqual(await due(new Date(Date.now() + 60_000)), []);
    });
  },
);
