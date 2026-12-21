import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { MedusaStoreCategoryLinkRepository } from "../../integrations/medusa/medusa-category-link.repository.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import {
  StoreCategoryAdminError,
  StoreCategoryAdminRepository,
} from "./store-category-admin.repository.js";

/*
  THE CATEGORY MANAGER ON THE DATABASE (card adf9ee85). What turns this red: the migration not adding the three columns or their
  defaults; a slug change without its history row or its 301, or a 301 to the old `/hu/kategoria/` path instead of the storefront's
  `/hu/categories/`; a stale form overwriting a newer save; a move under its own child; a slug a category held before taken by another
  one; a reorder that does not write the new values; a non-empty or already projected category deleted; a deletion that turns its UNAS
  mapping into "deliberately unmapped" instead of removing it; the projection's link written for a row a delete is removing.
*/
const gate = integrationDatabaseGate(process.env);
const PREFIX = "STORE-CAT-ADMIN-";

describe(
  "The category manager, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = String(Date.now() % 1_000_000);
    const slug = (s: string) => `store-cat-admin-${suffix}-${s}`;
    const repo = new StoreCategoryAdminRepository();
    const refused = async (work: () => Promise<unknown>) => {
      try {
        await work();
        return "none";
      } catch (error) {
        if (error instanceof StoreCategoryAdminError) return error.code;
        throw error;
      }
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
    });
    after(removeLeftovers);

    async function removeLeftovers() {
      const rows = await prisma.storeCategory.findMany({
        where: { slug: { startsWith: "store-cat-admin-" } },
        select: { id: true },
      });
      const ids = rows.map((r) => r.id);
      await prisma.externalReference.deleteMany({
        where: {
          system: "MEDUSA",
          entityType: "StoreCategory",
          entityId: { in: ids },
        },
      });
      await prisma.urlRedirect.deleteMany({ where: { entityId: { in: ids } } });
      await prisma.slugHistory.deleteMany({
        where: {
          entityType: "STORE_CATEGORY",
          slug: { startsWith: "store-cat-admin-" },
        },
      });
      await prisma.unasCategoryMapping.deleteMany({
        where: { unasCategory: { name: { startsWith: PREFIX } } },
      });
      await prisma.storeCategoryProduct.deleteMany({
        where: { storeCategoryId: { in: ids } },
      });
      // the parent relation is Restrict: the links go first, so even a cycle (a broken move rule would make one) is removable
      await prisma.storeCategory.updateMany({
        where: { id: { in: ids } },
        data: { parentId: null },
      });
      await prisma.storeCategory.deleteMany({ where: { id: { in: ids } } });
      await prisma.category.deleteMany({
        where: { name: { startsWith: PREFIX } },
      });
      await prisma.productVariant.deleteMany({
        where: { sku: { startsWith: PREFIX } },
      });
      await prisma.product.deleteMany({
        where: { name: { startsWith: PREFIX } },
      });
      nincsMaradek([
        {
          nev: "StoreCategory (category manager test)",
          darab: await prisma.storeCategory.count({
            where: { slug: { startsWith: "store-cat-admin-" } },
          }),
        },
      ]);
    }

    it("creates with the new columns' defaults, changes a slug with history and a 301 to /hu/categories/, and refuses a stale form", async () => {
      const created = await repo.create({
        name: `${PREFIX}LED`,
        slug: slug("led"),
        intro: "Felül",
        descriptionBottom: "Alul",
      });
      const renamed = await repo.update(
        created.id,
        { slug: slug("led-lampak"), showOnHomepage: true },
        created.updatedAt,
        null,
      );
      const history = await prisma.slugHistory.findMany({
        where: { entityType: "STORE_CATEGORY", entityId: created.id },
        select: { slug: true },
      });
      const redirect = await prisma.urlRedirect.findFirst({
        where: { entityType: "STORE_CATEGORY", entityId: created.id },
        select: { sourcePath: true, destinationPath: true, reason: true },
      });
      const stale = await refused(() =>
        repo.update(created.id, { name: "más" }, created.updatedAt, null),
      );
      assert.deepEqual(
        {
          defaults: [
            created.showInMenu,
            created.showOnHomepage,
            created.descriptionBottom,
            created.intro,
          ],
          renamed: [renamed.slug, renamed.showOnHomepage],
          history: history.map((h) => h.slug),
          redirect,
          stale,
        },
        {
          defaults: [true, false, "Alul", "Felül"],
          renamed: [slug("led-lampak"), true],
          history: [slug("led")],
          redirect: {
            sourcePath: `/hu/categories/${slug("led")}`,
            destinationPath: `/hu/categories/${slug("led-lampak")}`,
            reason: "SLUG_CHANGE",
          },
          stale: "STALE",
        },
      );
    });

    it("refuses a move under its own child, a slug held before by another category, and an unknown parent", async () => {
      const parent = await repo.create({
        name: `${PREFIX}Szülő`,
        slug: slug("szulo"),
      });
      const child = await repo.create({
        name: `${PREFIX}Gyerek`,
        slug: slug("gyerek"),
        parentId: parent.id,
      });
      const other = await repo.create({
        name: `${PREFIX}Más`,
        slug: slug("mas"),
      });
      // the parent's slug moves on: its old slug is history now, and nobody else may take it
      const moved = await repo.update(
        parent.id,
        { slug: slug("szulo-uj") },
        parent.updatedAt,
        null,
      );
      assert.deepEqual(
        {
          cycle: await refused(() =>
            repo.update(
              parent.id,
              { parentId: child.id },
              moved.updatedAt,
              null,
            ),
          ),
          takenNow: await refused(() =>
            repo.create({ name: "x", slug: slug("gyerek") }),
          ),
          takenBefore: await refused(() =>
            repo.update(
              other.id,
              { slug: slug("szulo") },
              other.updatedAt,
              null,
            ),
          ),
          ownOldSlugBack: (
            await repo.update(
              parent.id,
              { slug: slug("szulo") },
              moved.updatedAt,
              null,
            )
          ).slug,
          unknownParent: await refused(() =>
            repo.create({
              name: "x",
              slug: slug("arva"),
              parentId: "nincs-ilyen",
            }),
          ),
        },
        {
          cycle: "CYCLE",
          takenNow: "SLUG_TAKEN",
          takenBefore: "SLUG_TAKEN",
          ownOldSlugBack: slug("szulo"),
          unknownParent: "PARENT_NOT_FOUND",
        },
      );
    });

    it("writes a new sibling order, refuses an incomplete one, and lists the tree in that order", async () => {
      const root = await repo.create({
        name: `${PREFIX}Sor`,
        slug: slug("sor"),
      });
      const a = await repo.create({
        name: `${PREFIX}A`,
        slug: slug("sor-a"),
        parentId: root.id,
      });
      const b = await repo.create({
        name: `${PREFIX}B`,
        slug: slug("sor-b"),
        parentId: root.id,
      });
      const c = await repo.create({
        name: `${PREFIX}C`,
        slug: slug("sor-c"),
        parentId: root.id,
      });
      await repo.reorder(root.id, [c.id, a.id, b.id]);
      const incomplete = await refused(() =>
        repo.reorder(root.id, [a.id, b.id]),
      );
      const tree = (await repo.tree()).filter((n) => n.parentId === root.id);
      assert.deepEqual(
        {
          order: tree.map((n) => [n.slug, n.sortOrder]),
          incomplete,
          rootChildren: (await repo.tree()).find((n) => n.id === root.id)
            ?.childCount,
        },
        {
          order: [
            [slug("sor-c"), 10],
            [slug("sor-a"), 20],
            [slug("sor-b"), 30],
          ],
          incomplete: "REORDER",
          rootChildren: 3,
        },
      );
    });

    it("deletes only an empty, not yet projected category, and removes its UNAS mapping instead of nulling it", async () => {
      const withChild = await repo.create({
        name: `${PREFIX}Tele`,
        slug: slug("tele"),
      });
      await repo.create({
        name: `${PREFIX}Belső`,
        slug: slug("tele-belso"),
        parentId: withChild.id,
      });
      const withProduct = await repo.create({
        name: `${PREFIX}Termékes`,
        slug: slug("termekes"),
      });
      const product = await prisma.product.create({
        data: { name: `${PREFIX}Termék ${suffix}` },
        select: { id: true },
      });
      await prisma.storeCategoryProduct.create({
        data: {
          productId: product.id,
          storeCategoryId: withProduct.id,
          isPrimary: true,
        },
      });
      const projected = await repo.create({
        name: `${PREFIX}Kint`,
        slug: slug("kint"),
      });
      await prisma.externalReference.create({
        data: {
          system: "MEDUSA",
          entityType: "StoreCategory",
          entityId: projected.id,
          externalId: `pcat_${suffix}`,
        },
      });
      const empty = await repo.create({
        name: `${PREFIX}Üres`,
        slug: slug("ures"),
      });
      const unas = await prisma.category.create({
        data: { name: `${PREFIX}UNAS ${suffix}`, slug: slug("unas") },
        select: { id: true },
      });
      await prisma.unasCategoryMapping.create({
        data: { unasCategoryId: unas.id, storeCategoryId: empty.id },
      });
      assert.deepEqual(
        {
          children: await refused(() => repo.remove(withChild.id)),
          products: await refused(() => repo.remove(withProduct.id)),
          projected: await refused(() => repo.remove(projected.id)),
          empty: await refused(() => repo.remove(empty.id)),
          gone: await prisma.storeCategory.count({ where: { id: empty.id } }),
          mappingRows: await prisma.unasCategoryMapping.count({
            where: { unasCategoryId: unas.id },
          }),
        },
        {
          children: "HAS_CHILDREN",
          products: "HAS_PRODUCTS",
          projected: "PROJECTED",
          empty: "none",
          gone: 0,
          mappingRows: 0,
        },
      );
    });
    it("refuses to switch off a category that holds purchasable products only there, names them, and lets it go once they have another active category", async () => {
      const off = await repo.create({
        name: `${PREFIX}Kikapcs`,
        slug: slug("kikapcs"),
      });
      const other = await repo.create({
        name: `${PREFIX}Másik`,
        slug: slug("masik"),
      });
      const make = async (
        label: string,
        sellable: boolean,
        categoryIds: string[],
      ) => {
        const product = await prisma.product.create({
          data: {
            name: `${PREFIX}${label} ${suffix}`,
            webshopSellable: sellable,
          },
          select: { id: true },
        });
        await prisma.productVariant.create({
          data: {
            productId: product.id,
            sku: `${PREFIX}${label}-${suffix}`,
            name: label,
          },
        });
        for (const [index, categoryId] of categoryIds.entries())
          await prisma.storeCategoryProduct.create({
            data: {
              productId: product.id,
              storeCategoryId: categoryId,
              isPrimary: index === 0,
            },
          });
        return product.id;
      };
      await make("Csak itt", true, [off.id]);
      await make("Nem vásárolható", false, [off.id]);
      const both = await make("Itt és ott", true, [off.id, other.id]);
      const current = async () => (await repo.detail(off.id))!.updatedAt;
      let affected: unknown = null;
      let code = "none";
      try {
        await repo.update(off.id, { isActive: false }, await current(), null);
      } catch (error) {
        if (!(error instanceof StoreCategoryAdminError)) throw error;
        code = error.code;
        affected = error.affected;
      }
      assert.deepEqual(
        { code, affected, stillActive: (await repo.detail(off.id))!.isActive },
        {
          code: "HAS_SELLABLE_PRODUCTS",
          affected: {
            count: 1,
            sample: [
              {
                sku: `${PREFIX}Csak itt-${suffix}`,
                name: `${PREFIX}Csak itt ${suffix}`,
              },
            ],
          },
          stillActive: true,
        },
      );
      // the one product that stood only here moves to the other category: now the category may go
      await prisma.storeCategoryProduct.deleteMany({
        where: {
          storeCategoryId: off.id,
          product: { name: `${PREFIX}Csak itt ${suffix}` },
        },
      });
      await prisma.storeCategoryProduct.create({
        data: {
          productId: (
            await prisma.product.findFirstOrThrow({
              where: { name: `${PREFIX}Csak itt ${suffix}` },
              select: { id: true },
            })
          ).id,
          storeCategoryId: other.id,
          isPrimary: true,
        },
      });
      const done = await repo.update(
        off.id,
        { isActive: false },
        await current(),
        null,
      );
      assert.deepEqual(
        {
          active: done.isActive,
          bothKept: await prisma.storeCategoryProduct.count({
            where: { productId: both },
          }),
        },
        { active: false, bothKept: 2 },
      );
    });
    it("a switched-off PARENT is refused when a purchasable product stands only in its child, and a second category under an inactive parent does not protect", async () => {
      const parent = await repo.create({
        name: `${PREFIX}Szülő`,
        slug: slug("kk-szulo"),
      });
      const child = await repo.create({
        name: `${PREFIX}Gyerek`,
        slug: slug("kk-gyerek"),
        parentId: parent.id,
      });
      const deadParent = await repo.create({
        name: `${PREFIX}Holt szülő`,
        slug: slug("kk-holt-szulo"),
        isActive: false,
      });
      const underDead = await repo.create({
        name: `${PREFIX}Holt alatt`,
        slug: slug("kk-holt-alatt"),
        parentId: deadParent.id,
      });
      const flat = await repo.create({
        name: `${PREFIX}Lapos`,
        slug: slug("kk-lapos"),
      });
      const make = async (label: string, categoryIds: string[]) => {
        const product = await prisma.product.create({
          data: { name: `${PREFIX}${label} ${suffix}`, webshopSellable: true },
          select: { id: true },
        });
        await prisma.productVariant.create({
          data: {
            productId: product.id,
            sku: `${PREFIX}${label}-${suffix}`,
            name: label,
          },
        });
        for (const [index, categoryId] of categoryIds.entries())
          await prisma.storeCategoryProduct.create({
            data: {
              productId: product.id,
              storeCategoryId: categoryId,
              isPrimary: index === 0,
            },
          });
      };
      await make("Csak gyerek", [child.id]);
      await make("Holt alatti másik", [flat.id, underDead.id]);
      const attempt = async (id: string) => {
        try {
          await repo.update(
            id,
            { isActive: false },
            (await repo.detail(id))!.updatedAt,
            null,
          );
          return { code: "none", names: [] as string[] };
        } catch (error) {
          if (!(error instanceof StoreCategoryAdminError)) throw error;
          return {
            code: error.code,
            names: (error.affected?.sample ?? []).map((p) => p.name),
          };
        }
      };
      assert.deepEqual(
        { parent: await attempt(parent.id), flat: await attempt(flat.id) },
        {
          parent: {
            code: "HAS_SELLABLE_PRODUCTS",
            names: [`${PREFIX}Csak gyerek ${suffix}`],
          },
          flat: {
            code: "HAS_SELLABLE_PRODUCTS",
            names: [`${PREFIX}Holt alatti másik ${suffix}`],
          },
        },
      );
      assert.equal((await repo.detail(parent.id))!.isActive, true);
      assert.equal((await repo.detail(flat.id))!.isActive, true);
    });
    /*
      TWO SAVES AT ONCE (barracuda, #3479 CHANGES). READ COMMITTED lets two transactions read the same tree; without the tree lock and
      the conditional write, both checks pass and the second save silently wins, or two cross moves leave a cycle. A two-party barrier
      after the reads forces the interleaving when nothing serialises them; with the lock the second waits at the lock, so the first
      waits out the barrier's 1,5 s alone and commits, and the second then reads the committed state.
    */
    const twoPartyBarrier = () => {
      let arrived = 0;
      let release!: () => void;
      const all = new Promise<void>((resolve) => (release = resolve));
      return async () => {
        arrived += 1;
        if (arrived >= 2) release();
        await Promise.race([
          all,
          new Promise((resolve) => setTimeout(resolve, 1500)),
        ]);
      };
    };
    const outcome = (r: PromiseSettledResult<unknown>) =>
      r.status === "fulfilled"
        ? "ok"
        : r.reason instanceof StoreCategoryAdminError
          ? r.reason.code
          : String(r.reason);

    it("two saves of one form version: one goes through, the other is STALE, and the winner's value stays", async () => {
      const cat = await repo.create({
        name: `${PREFIX}Verseny`,
        slug: slug("verseny"),
      });
      repo.testHooks.afterRead = twoPartyBarrier();
      try {
        const results = await Promise.allSettled([
          repo.update(cat.id, { name: `${PREFIX}Első` }, cat.updatedAt, null),
          repo.update(
            cat.id,
            { name: `${PREFIX}Második` },
            cat.updatedAt,
            null,
          ),
        ]);
        const winner = results.findIndex((r) => r.status === "fulfilled");
        const stored = await prisma.storeCategory.findUnique({
          where: { id: cat.id },
          select: { name: true },
        });
        assert.deepEqual(
          { outcomes: results.map(outcome).sort(), stored: stored?.name },
          {
            outcomes: ["STALE", "ok"],
            stored: winner === 0 ? `${PREFIX}Első` : `${PREFIX}Második`,
          },
        );
      } finally {
        repo.testHooks = {};
      }
    });

    it("two cross moves at once: one goes through, the other is a CYCLE, and the tree has no cycle", async () => {
      const root = await repo.create({
        name: `${PREFIX}Kereszt`,
        slug: slug("kereszt"),
      });
      const a = await repo.create({
        name: `${PREFIX}KA`,
        slug: slug("kereszt-a"),
        parentId: root.id,
      });
      const b = await repo.create({
        name: `${PREFIX}KB`,
        slug: slug("kereszt-b"),
        parentId: root.id,
      });
      repo.testHooks.afterRead = twoPartyBarrier();
      try {
        const results = await Promise.allSettled([
          repo.update(a.id, { parentId: b.id }, a.updatedAt, null),
          repo.update(b.id, { parentId: a.id }, b.updatedAt, null),
        ]);
        const rows = await prisma.storeCategory.findMany({
          where: { id: { in: [a.id, b.id] } },
          select: { id: true, parentId: true },
        });
        const parent = new Map(rows.map((r) => [r.id, r.parentId]));
        const cycle = parent.get(a.id) === b.id && parent.get(b.id) === a.id;
        assert.deepEqual(
          { outcomes: results.map(outcome).sort(), cycle },
          { outcomes: ["CYCLE", "ok"], cycle: false },
        );
      } finally {
        repo.testHooks = {};
      }
    });

    /*
      THE PROJECTION'S LINK AND A DELETE AT ONCE (barracuda, #3479 review 71746). The delete has checked that no link exists and waits
      (the seam) while holding the tree lock; the projection then writes its link. Under the lock the link waits for the delete to
      commit, finds the row gone and writes nothing. Without it the link sees the row (not yet deleted for others), is written, and the
      delete commits anyway: a link to nothing, and in the shop an active category the manager can no longer see.
    */
    it("a link written while a delete holds the tree lock waits, finds the row gone and writes nothing", async () => {
      const links = new MedusaStoreCategoryLinkRepository();
      const kept = await repo.create({
        name: `${PREFIX}Marad`,
        slug: slug("link-marad"),
      });
      const gone = await repo.create({
        name: `${PREFIX}Torolt`,
        slug: slug("link-torolt"),
      });
      let deleteHasChecked!: () => void;
      const checked = new Promise<void>(
        (resolve) => (deleteHasChecked = resolve),
      );
      repo.testHooks.afterRead = async () => {
        deleteHasChecked();
        await new Promise((resolve) => setTimeout(resolve, 800));
      };
      try {
        const removal = repo.remove(gone.id);
        await checked;
        const linkedGone = await links.linkUnderTreeLock(
          "link",
          gone.id,
          `pcat_${suffix}_torolt`,
          new Date(),
        );
        await removal;
        repo.testHooks = {};
        const linkedKept = await links.linkUnderTreeLock(
          "link",
          kept.id,
          `pcat_${suffix}_marad`,
          new Date(),
        );
        const rows = await prisma.externalReference.findMany({
          where: {
            system: "MEDUSA",
            entityType: "StoreCategory",
            entityId: { in: [kept.id, gone.id] },
          },
          select: { entityId: true, externalId: true },
        });
        assert.deepEqual(
          {
            linkedGone,
            linkedKept,
            rows: rows.map((r) => [
              r.entityId === kept.id ? "kept" : "gone",
              r.externalId,
            ]),
            keptNowRefused: await refused(() => repo.remove(kept.id)),
          },
          {
            linkedGone: false,
            linkedKept: true,
            rows: [["kept", `pcat_${suffix}_marad`]],
            keptNowRefused: "PROJECTED",
          },
        );
      } finally {
        repo.testHooks = {};
      }
    });
  },
);
