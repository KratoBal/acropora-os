import "reflect-metadata";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";

/**
 * THE DATA STEP OF `20261227060000_backfill_product_long_description`, RUN AGAINST A REAL PostgreSQL (card 388088ee).
 *
 * WHY THIS FILE EXISTS: the CI step that applies the migrations runs on an EMPTY database, so it proves the SQL parses, not that it
 * fills the right rows with the right text. This runs the migration file verbatim on a scratch schema with minimal "Product" and
 * "UnasProductSnapshot" tables, then a second time. The real tables are never touched.
 *
 * Runs only on a database named for testing; see integrationDatabaseGate.
 */
const gate = integrationDatabaseGate(process.env);

const MIGRATION = readFileSync(
  new URL(
    "../../../../../packages/database/prisma/migrations/20261227060000_backfill_product_long_description/migration.sql",
    import.meta.url,
  ),
  "utf8",
);

const OLD = "2026-08-01T00:00:00.000Z";
const SALT_25 = "cms0qh65p08sfli06mkoaog4o";
const LISTED = "cms0qh7nq0ab0li06n42yz1ot";
const PACK = "<p>Kiszerelés: 20 kg kartondobozban - víz és páraálló</p>";
const SAVED =
  '<img src="https://shop.unas.hu/shop_ordered/47679/pic/maxspect.png" width="5" alt="" />';
const FRAME =
  '<iframe src="https://www.youtube.com/embed/571n7mqBcmc?feature=oembed"></iframe>';

/** id -> [the product's own field, the mirror's text] */
const ROWS: Record<string, [string | null, string | null]> = {
  empty: [null, "<p>Szöveg, <strong>jelöléssel</strong></p>"],
  blank: [" \n", "<p>Szöveg</p>"],
  filled: ["<p>Saját</p>", "<p>A tükörből</p>"],
  "no-mirror-text": [null, null],
  "markup-only": [
    null,
    '<meta charset="UTF-8" />\n<div class="x"></div><p>&nbsp;\u00a0</p>',
  ],
  [LISTED]: [null, "<p>Csomag tartalma: 12 kapszula</p>"],
  pictures: [
    null,
    `<p>Elöl<img hspace="0" alt=""\n src="https://www.marine-aquatics.eu/a.jpg" /></p>${SAVED}<img src="//shop.unas.hu/shop_ordered/47679/pic/30.png"><IMG SRC="http://www.autoaqua.com.tw/b.png"/>${FRAME}<p>hátul</p><img src="/images/leiras/sajat.png">`,
  ],
  "picture-only": [null, '<p><img src="https://example.com/a.jpg" /></p>'],
  price: [
    null,
    "<p>Fragjeink 1000Ft/fej-es áron elérhetőek. <br /><br />A képen látható korall, csak illusztráció! <br />Méret: 3 fej</p>",
  ],
  [SALT_25]: [null, `<p>Só</p>\n${PACK}\n<p>Adagolás</p>`],
  "salt-20": [null, `<p>Só</p>\n${PACK}`],
  link: [
    null,
    '<p>Szűrő a <a href="FLIPPER DEEP SEE MAX - MÁGNESES NAGYÍTÓ 3/4" 20mm="">FLIPPER DEEP SEE MAX</a> nagyítóhoz, <a href="https://shop.acropora.hu/x">itt</a></p>',
  ],
};

describe(
  "the long description backfill migration (real PostgreSQL)",
  { skip: gate.mode === "skip" },
  () => {
    const schema = `migracio_proba_${Date.now() % 1_000_000_000}`;
    let first: Record<string, { text: string | null; at: Date }> = {};

    async function runMigration(): Promise<number> {
      return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
        // a server on Budapest time must still write UTC
        await tx.$executeRawUnsafe(`SET LOCAL timezone TO 'Europe/Budapest'`);
        return tx.$executeRawUnsafe(MIGRATION);
      });
    }

    async function products() {
      const rows = await prisma.$queryRawUnsafe<
        { id: string; text: string | null; at: Date }[]
      >(
        `SELECT "id", "descriptionLong" AS "text", "updatedAt" AS "at" FROM "${schema}"."Product"`,
      );
      return Object.fromEntries(
        rows.map(({ id, text, at }) => [id, { text, at }]),
      );
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await prisma.$executeRawUnsafe(
        `CREATE TABLE "${schema}"."Product" ("id" TEXT PRIMARY KEY, "descriptionLong" TEXT, "updatedAt" TIMESTAMP(3) NOT NULL)`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE TABLE "${schema}"."UnasProductSnapshot" ("productId" TEXT UNIQUE, "descriptionLong" TEXT)`,
      );
      for (const [id, [own, mirror]] of Object.entries(ROWS)) {
        await prisma.$executeRawUnsafe(
          `INSERT INTO "${schema}"."Product" VALUES ($1, $2, '2026-08-01 00:00:00')`,
          id,
          own,
        );
        await prisma.$executeRawUnsafe(
          `INSERT INTO "${schema}"."UnasProductSnapshot" VALUES ($1, $2)`,
          id,
          mirror,
        );
      }
      await prisma.$executeRawUnsafe(
        `INSERT INTO "${schema}"."Product" VALUES ('no-mirror', NULL, '2026-08-01 00:00:00')`,
      );
      await runMigration();
      first = await products();
    });

    after(async () => {
      await prisma.$executeRawUnsafe(
        `DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
      );
    });

    it("fills an empty or blank field with the mirror's text, unchanged", () => {
      assert.equal(first.empty!.text, ROWS.empty![1]);
      assert.equal(first.blank!.text, ROWS.blank![1]);
    });

    it("never overwrites a filled field", () => {
      assert.equal(first.filled!.text, "<p>Saját</p>");
      assert.equal(first.filled!.at.toISOString(), OLD);
    });

    it("leaves out the listed products and the texts without a word", () => {
      for (const id of [
        LISTED,
        "markup-only",
        "picture-only",
        "no-mirror-text",
        "no-mirror",
      ]) {
        assert.equal(first[id]!.text, null, id);
        assert.equal(first[id]!.at.toISOString(), OLD, id);
      }
    });

    it("cuts the pictures of other servers, keeps our saved copies, own paths and the video frame", () => {
      assert.equal(
        first.pictures!.text,
        `<p>Elöl</p>${SAVED}${FRAME}<p>hátul</p><img src="/images/leiras/sajat.png">`,
      );
    });

    it("cuts the quoted price and nothing after it", () => {
      assert.equal(
        first.price!.text,
        "<p>A képen látható korall, csak illusztráció! <br />Méret: 3 fej</p>",
      );
    });

    it("cuts the wrong pack size only where it is wrong", () => {
      assert.equal(first[SALT_25]!.text, "<p>Só</p>\n\n<p>Adagolás</p>");
      assert.equal(first["salt-20"]!.text, ROWS["salt-20"]![1]);
    });

    it("keeps the words of the broken link and leaves the old shop's links to the projection", () => {
      assert.equal(
        first.link!.text,
        '<p>Szűrő a FLIPPER DEEP SEE MAX nagyítóhoz, <a href="https://shop.acropora.hu/x">itt</a></p>',
      );
    });

    it("moves updatedAt in UTC, so the projection takes the product up", () => {
      const age = Date.now() - first.empty!.at.getTime();
      assert.ok(Math.abs(age) < 5 * 60_000, `age: ${age} ms`);
    });

    it("does nothing the second time, and does not change the mirror", async () => {
      assert.equal(await runMigration(), 0);
      assert.deepEqual(await products(), first);
      const mirror = await prisma.$queryRawUnsafe<
        { id: string; text: string | null }[]
      >(
        `SELECT "productId" AS "id", "descriptionLong" AS "text" FROM "${schema}"."UnasProductSnapshot"`,
      );
      assert.equal(mirror.length, Object.keys(ROWS).length);
      for (const row of mirror) assert.equal(row.text, ROWS[row.id]![1]);
    });
  },
);
