import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { WebshopLegalRepository } from "./webshop-legal.repository.js";

/**
 * THE LEGAL TEXTS' LOCK, on a real Postgres (acrobot 77794 / 77796, 2026-12-22). The unit specs fake the repository; what only a database can show is the row lock itself
 * (`SELECT ... FOR UPDATE` in the text save and in the first-use stamp), the migration's seeded versions, the copy of a version's texts and the exclusive activation.
 * WHAT TURNS IT RED: a text saved on a version a confirmation went out with; the stamp changing on a second use; a stamp that does not create a missing version row;
 * a copy that misses a text or touches the source; two versions active; a save racing the stamp that ends with a text on a LOCKED version (the race test: the save
 * returns "ok" exactly when its text is there, and then the stamp came after it); a seeded code version missing.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "wlt-";

describe(
  "WebshopLegalRepository (a real database)",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new WebshopLegalRepository();
    const n = Date.now() % 1_000_000;
    const id = (k: string) => `${PREFIX}${k}-${n}`;
    let activeBefore: string | null = null;

    async function removeLeftovers() {
      await prisma.webshopLegalText.deleteMany({
        where: { version: { startsWith: PREFIX } },
      });
      await prisma.webshopLegalVersion.deleteMany({
        where: { id: { startsWith: PREFIX } },
      });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      activeBefore = (await repository.active())?.id ?? null;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      if (activeBefore) await repository.activate(activeBefore);
      nincsMaradek([
        {
          nev: "WebshopLegalVersion by test prefix",
          darab: await prisma.webshopLegalVersion.count({
            where: { id: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "WebshopLegalText by test prefix",
          darab: await prisma.webshopLegalText.count({
            where: { version: { startsWith: PREFIX } },
          }),
        },
      ]);
    });

    it("the migration seeded the code's three versions, the live one active and none used", async () => {
      const rows = await repository.versionRows();
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const v of [
        "unas-shop-2026-09-29",
        "fogyasztobarat-JPNFMVH0",
        "teszt-mod",
      ])
        assert.ok(byId.has(v), v);
      assert.equal(byId.get("teszt-mod")!.active, false);
      assert.equal(rows.filter((r) => r.active).length <= 1, true);
    });

    it("a text saved on a free version is stored and overwritten; a blank (null) deletes the row", async () => {
      const v = id("free");
      assert.equal(
        await repository.createVersion({
          id: v,
          label: "Próba",
          copyFrom: null,
          createdByUserId: null,
        }),
        "ok",
      );
      for (const text of ["Első.", "Második."])
        assert.equal(
          await repository.saveText({
            version: v,
            blockId: "aszf",
            text,
            updatedByUserId: null,
          }),
          "ok",
        );
      assert.equal((await repository.texts())[v]?.aszf, "Második.");
      assert.equal(
        await repository.saveText({
          version: v,
          blockId: "aszf",
          text: null,
          updatedByUserId: null,
        }),
        "ok",
      );
      assert.equal((await repository.texts())[v]?.aszf, undefined);
    });

    it("the first use locks the version: its stamp is set once, a later save is refused and changes nothing, a second use leaves the stamp", async () => {
      const v = id("used");
      await repository.createVersion({
        id: v,
        label: "Használt",
        copyFrom: null,
        createdByUserId: null,
      });
      await repository.saveText({
        version: v,
        blockId: "aszf",
        text: "Eredeti.",
        updatedByUserId: null,
      });
      await repository.markUsed(v, "Használt");
      const first = (await repository.versionRows()).find(
        (r) => r.id === v,
      )!.firstUsedAt;
      assert.ok(first);
      assert.equal(
        await repository.saveText({
          version: v,
          blockId: "aszf",
          text: "Módosítás.",
          updatedByUserId: null,
        }),
        "locked",
      );
      assert.equal(
        await repository.saveText({
          version: v,
          blockId: "aszf",
          text: null,
          updatedByUserId: null,
        }),
        "locked",
      );
      assert.equal((await repository.texts())[v]?.aszf, "Eredeti.");
      await repository.markUsed(v, "Használt");
      const second = (await repository.versionRows()).find(
        (r) => r.id === v,
      )!.firstUsedAt;
      assert.equal(second!.getTime(), first.getTime());
    });

    it("a stamp for a version the table lacks creates it, stamped and inactive, with the given label; an unknown version takes no text", async () => {
      const v = id("missing");
      await repository.markUsed(v, "Hiányzó sor");
      const row = (await repository.versionRows()).find((r) => r.id === v)!;
      assert.equal(row.label, "Hiányzó sor");
      assert.equal(row.active, false);
      assert.ok(row.firstUsedAt);
      assert.equal(
        await repository.saveText({
          version: id("never-existed"),
          blockId: "aszf",
          text: "x",
          updatedByUserId: null,
        }),
        "unknown-version",
      );
    });

    it("a new version copies every text of its source and leaves the source alone; an existing id or an unknown source writes nothing", async () => {
      const src = id("src");
      const copy = id("copy");
      await repository.createVersion({
        id: src,
        label: "Forrás",
        copyFrom: null,
        createdByUserId: null,
      });
      for (const block of ["aszf", "adatkezeles"])
        await repository.saveText({
          version: src,
          blockId: block,
          text: `A(z) ${block} szövege.`,
          updatedByUserId: null,
        });
      assert.equal(
        await repository.createVersion({
          id: copy,
          label: "Másolat",
          copyFrom: src,
          createdByUserId: null,
        }),
        "ok",
      );
      const texts = await repository.texts();
      assert.deepEqual({ ...texts[copy] }, { ...texts[src] });
      assert.equal(
        await repository.createVersion({
          id: copy,
          label: "Újra",
          copyFrom: null,
          createdByUserId: null,
        }),
        "exists",
      );
      assert.equal(
        await repository.createVersion({
          id: id("orphan"),
          label: "Árva",
          copyFrom: id("nincs-ilyen"),
          createdByUserId: null,
        }),
        "unknown-version",
      );
      assert.equal(
        (await repository.versionRows()).some((r) => r.id === id("orphan")),
        false,
      );
    });

    it("activation is exclusive: exactly one version is active after it, and an unknown id changes nothing", async () => {
      const v = id("act");
      await repository.createVersion({
        id: v,
        label: "Aktív próba",
        copyFrom: null,
        createdByUserId: null,
      });
      assert.equal(await repository.activate(v), "ok");
      const rows = await repository.versionRows();
      assert.deepEqual(
        rows.filter((r) => r.active).map((r) => r.id),
        [v],
      );
      assert.equal(await repository.activate(id("nincs")), "unknown-version");
      assert.equal((await repository.active())?.id, v);
    });

    it("a save racing the first-use stamp: the save says ok exactly when its text is stored, and then the stamp came after it", async () => {
      for (let i = 0; i < 10; i++) {
        const v = id(`race${i}`);
        await repository.createVersion({
          id: v,
          label: "Verseny",
          copyFrom: null,
          createdByUserId: null,
        });
        const [saved] = await Promise.all([
          repository.saveText({
            version: v,
            blockId: "aszf",
            text: "Verseny szöveg.",
            updatedByUserId: null,
          }),
          repository.markUsed(v, "Verseny"),
        ]);
        const stored = (await repository.texts())[v]?.aszf;
        assert.equal(
          saved === "ok",
          stored === "Verseny szöveg.",
          `round ${i}`,
        );
        assert.ok(saved === "ok" || saved === "locked", `round ${i}: ${saved}`);
        const row = (await repository.versionRows()).find((r) => r.id === v)!;
        assert.ok(row.firstUsedAt, `round ${i}`);
      }
    });
  },
);
