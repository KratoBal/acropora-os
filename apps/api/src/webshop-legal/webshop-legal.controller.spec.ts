import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NotFoundException } from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import {
  SaveWebshopLegalTextDto,
  WebshopLegalController,
} from "./webshop-legal.controller.js";
import type {
  StoredLegalText,
  WebshopLegalRepository,
} from "./webshop-legal.repository.js";

/** An in-memory repository: what the controller asks of the real one, and who saved what. */
const fakeRepository = () => {
  const rows = new Map<string, StoredLegalText & { by: string | null }>();
  const key = (v: string, b: string) => `${v}|${b}`;
  const repo = {
    rows: async () => [...rows.values()],
    save: async (i: {
      version: string;
      blockId: string;
      text: string;
      updatedByUserId: string | null;
    }) => {
      rows.set(key(i.version, i.blockId), {
        version: i.version,
        blockId: i.blockId,
        text: i.text,
        updatedAt: new Date("2026-12-22T12:00:00.000Z"),
        by: i.updatedByUserId,
      });
    },
    remove: async (v: string, b: string) => {
      rows.delete(key(v, b));
    },
  };
  return {
    repo: repo as unknown as WebshopLegalRepository,
    rows,
  };
};
const user = { id: "u-1" } as AuthenticatedUser;
const live = "fogyasztobarat-JPNFMVH0";
const dto = (text: string) =>
  Object.assign(new SaveWebshopLegalTextDto(), { text });
const BLOCKS = [
  "aszf",
  "elallasi-tajekoztato",
  "elallasi-nyilatkozat",
  "adatkezeles",
] as const;

/*
  THE SETTINGS PAGE'S API (acrobot 77757). What turns these red: a version listed without the four documents in order; a version complete before all four are saved; a blank text
  "saved" as a text (the list would say complete, the mail would still print the placeholder); a block of ANOTHER version counting; an unknown version or document accepted; the
  seller's numbers missing from the overview; the saver not recorded; a saved text altered on the way back to the editor.
*/
describe("WebshopLegalController", () => {
  it("lists every version the checkout records with the four documents in order, all gaps, and the seller's data", async () => {
    const { repo } = fakeRepository();
    const view = await new WebshopLegalController(repo).overview();
    assert.deepEqual(
      view.versions.map((v) => v.version),
      ["unas-shop-2026-09-29", "fogyasztobarat-JPNFMVH0", "teszt-mod"],
    );
    for (const v of view.versions) {
      assert.deepEqual(
        v.blocks.map((b) => b.id),
        [...BLOCKS],
      );
      assert.ok(
        v.blocks.every(
          (b) => !b.filled && b.text === "" && b.updatedAt === null,
        ),
      );
      assert.equal(v.complete, false, v.version);
      assert.equal(v.missing.length, 4, v.version);
      assert.equal(v.testShop, v.version === "teszt-mod");
    }
    const company = Object.fromEntries(
      view.company.map((c) => [c.label, c.value]),
    );
    assert.equal(company["Adószám"], "23916229-2-42");
    assert.equal(company["Cégjegyzékszám"], "01-09-984032");
  });

  it("a saved block is filled and stamped; the version is complete only when all four are saved", async () => {
    const { repo, rows } = fakeRepository();
    const c = new WebshopLegalController(repo);
    let view = await c.save(live, "aszf", dto("Első.\r\n\r\nMásodik."), user);
    const version = () => view.versions.find((v) => v.version === live)!;
    assert.equal(version().blocks[0]!.filled, true);
    assert.equal(version().blocks[0]!.text, "Első.\n\nMásodik.");
    assert.equal(version().blocks[0]!.updatedAt, "2026-12-22T12:00:00.000Z");
    assert.equal(version().complete, false);
    assert.deepEqual(version().missing, [
      "Tájékoztató az elállási jogról",
      "Elállási nyilatkozat (minta)",
      "Adatkezelési tájékoztató",
    ]);
    for (const block of BLOCKS.slice(1))
      view = await c.save(live, block, dto(`A(z) ${block} szövege.`), user);
    assert.equal(version().complete, true);
    assert.deepEqual(version().missing, []);
    // the other live version and the test shop are separate
    assert.equal(
      view.versions.find((v) => v.version === "unas-shop-2026-09-29")!.complete,
      false,
    );
    assert.equal(rows.get(`${live}|aszf`)!.by, "u-1");
  });

  it("a text with no paragraph deletes the row: the block is a gap again, and the version incomplete", async () => {
    const { repo, rows } = fakeRepository();
    const c = new WebshopLegalController(repo);
    for (const block of BLOCKS) await c.save(live, block, dto("Szöveg."), user);
    assert.equal(rows.size, 4);
    for (const blank of ["", "   ", "\n\n \n"]) {
      const view = await c.save(live, "adatkezeles", dto(blank), user);
      const v = view.versions.find((x) => x.version === live)!;
      assert.equal(
        rows.has(`${live}|adatkezeles`),
        false,
        JSON.stringify(blank),
      );
      assert.equal(v.blocks[3]!.filled, false);
      assert.equal(v.complete, false);
      assert.deepEqual(v.missing, ["Adatkezelési tájékoztató"]);
      await c.save(live, "adatkezeles", dto("Újra."), user);
    }
  });

  it("a saved draft with an open mark is stored as typed, flagged open, and does not count: the version stays incomplete", async () => {
    const { repo } = fakeRepository();
    const c = new WebshopLegalController(repo);
    for (const block of BLOCKS.slice(1))
      await c.save(live, block, dto(`A(z) ${block} szövege.`), user);
    const view = await c.save(
      live,
      "aszf",
      dto("Vázlat. [KITÖLTENDŐ: jogi ellenőrzés]"),
      user,
    );
    const v = view.versions.find((x) => x.version === live)!;
    const aszf = v.blocks[0]!;
    assert.equal(aszf.text, "Vázlat. [KITÖLTENDŐ: jogi ellenőrzés]");
    assert.equal(aszf.filled, false);
    assert.equal(aszf.open, true);
    assert.equal(v.complete, false);
    assert.deepEqual(v.missing, ["Általános szerződési feltételek"]);
    // the other three are filled and not open
    assert.ok(v.blocks.slice(1).every((b) => b.filled && !b.open));
    // the mark taken out, the version is complete
    const done = await c.save(live, "aszf", dto("Kész szöveg."), user);
    const d = done.versions.find((x) => x.version === live)!;
    assert.equal(d.complete, true);
    assert.equal(d.blocks[0]!.open, false);
  });

  it("404 for a version or a document the OS does not know, and nothing is stored", async () => {
    const { repo, rows } = fakeRepository();
    const c = new WebshopLegalController(repo);
    await assert.rejects(
      c.save("regi-bolt-2020", "aszf", dto("x"), user),
      NotFoundException,
    );
    await assert.rejects(
      c.save(live, "impresszum", dto("x"), user),
      NotFoundException,
    );
    await assert.rejects(
      c.save("__proto__", "aszf", dto("x"), user),
      NotFoundException,
    );
    assert.equal(rows.size, 0);
  });
});
