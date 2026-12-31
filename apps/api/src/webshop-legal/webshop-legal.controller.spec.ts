import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import { WebshopLegalActiveController } from "../integrations/webshop-mail/webshop-legal-active.controller.js";
import {
  ActivateWebshopLegalVersionDto,
  CreateWebshopLegalVersionDto,
  SaveWebshopLegalTextDto,
  WebshopLegalController,
} from "./webshop-legal.controller.js";
import type {
  LegalWriteResult,
  StoredLegalText,
  StoredLegalVersion,
  WebshopLegalRepository,
} from "./webshop-legal.repository.js";

const NOW = new Date("2026-12-22T12:00:00.000Z");
const LIVE = "fogyasztobarat-JPNFMVH0";
const OLD = "unas-shop-2026-09-29";
const TEST = "teszt-mod";

/**
 * An in-memory repository with the semantics of the real one: the three code versions seeded like the migration does (the live one active), a text save refused on a locked
 * version, an activation exclusive, a creation copying texts. `by` keeps who saved what.
 */
const fakeRepository = (seed: Partial<Record<string, Date>> = {}) => {
  const texts = new Map<string, StoredLegalText & { by: string | null }>();
  const versions = new Map<string, StoredLegalVersion>();
  const addVersion = (id: string, label: string, active: boolean) =>
    versions.set(id, {
      id,
      label,
      active,
      firstUsedAt: seed[id] ?? null,
      createdAt: NOW,
    });
  addVersion(OLD, "a mai bolt feltételei (2026-09-29)", false);
  addVersion(LIVE, "a Fogyasztóbarát dokumentumai", true);
  addVersion(TEST, "teszt kirakat", false);
  const key = (v: string, b: string) => `${v}|${b}`;
  const repo = {
    rows: async () => [...texts.values()],
    versionRows: async () => [...versions.values()],
    saveText: async (i: {
      version: string;
      blockId: string;
      text: string | null;
      updatedByUserId: string | null;
    }): Promise<LegalWriteResult> => {
      const v = versions.get(i.version);
      if (!v) return "unknown-version";
      if (v.firstUsedAt) return "locked";
      if (i.text === null) texts.delete(key(i.version, i.blockId));
      else
        texts.set(key(i.version, i.blockId), {
          version: i.version,
          blockId: i.blockId,
          text: i.text,
          updatedAt: NOW,
          by: i.updatedByUserId,
        });
      return "ok";
    },
    createVersion: async (i: {
      id: string;
      label: string;
      copyFrom: string | null;
    }): Promise<LegalWriteResult> => {
      if (versions.has(i.id)) return "exists";
      if (i.copyFrom && !versions.has(i.copyFrom)) return "unknown-version";
      addVersion(i.id, i.label, false);
      if (i.copyFrom)
        for (const t of [...texts.values()].filter(
          (x) => x.version === i.copyFrom,
        ))
          texts.set(key(i.id, t.blockId), { ...t, version: i.id });
      return "ok";
    },
    activate: async (id: string): Promise<LegalWriteResult> => {
      if (!versions.has(id)) return "unknown-version";
      for (const [k, v] of versions)
        versions.set(k, { ...v, active: k === id });
      return "ok";
    },
  };
  return {
    repo: repo as unknown as WebshopLegalRepository,
    texts,
    versions,
  };
};
const user = { id: "u-1" } as AuthenticatedUser;
const dto = (text: string) =>
  Object.assign(new SaveWebshopLegalTextDto(), { text });
const BLOCKS = [
  "aszf",
  "elallasi-tajekoztato",
  "elallasi-nyilatkozat",
  "adatkezeles",
] as const;
const fill = async (c: WebshopLegalController, version: string) => {
  for (const block of BLOCKS)
    await c.save(version, block, dto(`A(z) ${block} szövege.`), user);
};
const create = (id: string, label: string, copyFrom?: string) =>
  Object.assign(new CreateWebshopLegalVersionDto(), { id, label, copyFrom });
const activate = (version: string) =>
  Object.assign(new ActivateWebshopLegalVersionDto(), { version });

/*
  THE SETTINGS PAGE'S API (acrobot 77757, 77794, 77796). What turns these red: a version listed without the four documents in order; a version complete before all four are saved;
  a blank text "saved" as a text; a block of ANOTHER version counting; an unknown version or document accepted; the seller's numbers missing; the saver not recorded; a LOCKED version
  (a live confirmation went out with it) still taking a text; a new version not copying, or free to collide with an existing id; a bad id accepted; an incomplete or the test
  shop's version made active; two versions active at once.
*/
describe("WebshopLegalController: texts", () => {
  it("lists the three versions with the four documents in order, all gaps, the live one active, none locked, and the seller's data", async () => {
    const { repo } = fakeRepository();
    const view = await new WebshopLegalController(repo).overview();
    assert.deepEqual(
      view.versions.map((v) => v.version),
      [OLD, LIVE, TEST],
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
      assert.equal(v.testShop, v.version === TEST);
      assert.equal(v.builtIn, true);
      assert.equal(v.locked, false);
      assert.equal(v.firstUsedAt, null);
      assert.equal(v.active, v.version === LIVE);
    }
    const company = Object.fromEntries(
      view.company.map((c) => [c.label, c.value]),
    );
    assert.equal(company["Adószám"], "23916229-2-42");
    // the customer-facing contact is the shop's, not the office's info@ (Balázs, 2026-12-22, #14)
    assert.equal(company["E-mail"], "webshop@acropora.hu");
    assert.equal(company["Cégjegyzékszám"], "01-09-984032");
  });

  it("a saved block is filled and stamped; the version is complete only when all four are saved", async () => {
    const { repo, texts } = fakeRepository();
    const c = new WebshopLegalController(repo);
    let view = await c.save(LIVE, "aszf", dto("Első.\r\n\r\nMásodik."), user);
    const version = () => view.versions.find((v) => v.version === LIVE)!;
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
      view = await c.save(LIVE, block, dto(`A(z) ${block} szövege.`), user);
    assert.equal(version().complete, true);
    assert.deepEqual(version().missing, []);
    assert.equal(view.versions.find((v) => v.version === OLD)!.complete, false);
    assert.equal(texts.get(`${LIVE}|aszf`)!.by, "u-1");
  });

  it("a text with no paragraph deletes the row: the block is a gap again, and the version incomplete", async () => {
    const { repo, texts } = fakeRepository();
    const c = new WebshopLegalController(repo);
    await fill(c, LIVE);
    assert.equal(texts.size, 4);
    for (const blank of ["", "   ", "\n\n \n"]) {
      const view = await c.save(LIVE, "adatkezeles", dto(blank), user);
      const v = view.versions.find((x) => x.version === LIVE)!;
      assert.equal(
        texts.has(`${LIVE}|adatkezeles`),
        false,
        JSON.stringify(blank),
      );
      assert.equal(v.blocks[3]!.filled, false);
      assert.equal(v.complete, false);
      assert.deepEqual(v.missing, ["Adatkezelési tájékoztató"]);
      await c.save(LIVE, "adatkezeles", dto("Újra."), user);
    }
  });

  it("a saved draft with an open mark is stored as typed, flagged open, and does not count", async () => {
    const { repo } = fakeRepository();
    const c = new WebshopLegalController(repo);
    for (const block of BLOCKS.slice(1))
      await c.save(LIVE, block, dto(`A(z) ${block} szövege.`), user);
    const view = await c.save(
      LIVE,
      "aszf",
      dto("Vázlat. [KITÖLTENDŐ: jogi ellenőrzés]"),
      user,
    );
    const v = view.versions.find((x) => x.version === LIVE)!;
    assert.equal(v.blocks[0]!.text, "Vázlat. [KITÖLTENDŐ: jogi ellenőrzés]");
    assert.equal(v.blocks[0]!.filled, false);
    assert.equal(v.blocks[0]!.open, true);
    assert.equal(v.complete, false);
    assert.deepEqual(v.missing, ["Általános szerződési feltételek"]);
    const done = await c.save(LIVE, "aszf", dto("Kész szöveg."), user);
    assert.equal(done.versions.find((x) => x.version === LIVE)!.complete, true);
  });

  it("404 for a version or a document the OS does not know (also an object property name), and nothing is stored", async () => {
    const { repo, texts } = fakeRepository();
    const c = new WebshopLegalController(repo);
    for (const bad of [
      "regi-bolt-2020",
      "__proto__",
      "constructor",
      "toString",
    ])
      await assert.rejects(
        c.save(bad, "aszf", dto("x"), user),
        NotFoundException,
        bad,
      );
    await assert.rejects(
      c.save(LIVE, "impresszum", dto("x"), user),
      NotFoundException,
    );
    assert.equal(texts.size, 0);
  });
});

describe("WebshopLegalController: the lock", () => {
  it("a version a live confirmation went out with takes no text: 409, nothing changes, and the view says locked", async () => {
    const used = new Date("2026-12-23T07:00:00.000Z");
    const { repo, texts } = fakeRepository({ [LIVE]: used });
    const c = new WebshopLegalController(repo);
    await assert.rejects(
      c.save(LIVE, "aszf", dto("Módosítás."), user),
      (e: unknown) =>
        e instanceof ConflictException &&
        /új verziót|új verzió/.test(e.message),
    );
    await assert.rejects(
      c.save(LIVE, "aszf", dto(""), user),
      ConflictException,
    );
    assert.equal(texts.size, 0);
    const v = (await c.overview()).versions.find((x) => x.version === LIVE)!;
    assert.equal(v.locked, true);
    assert.equal(v.firstUsedAt, "2026-12-23T07:00:00.000Z");
    // the other versions stay editable
    await c.save(OLD, "aszf", dto("Szabad."), user);
    assert.equal(texts.size, 1);
  });

  it("a new version copies a version's texts, is free and inactive while the old one stays locked, and can then be edited", async () => {
    const { repo } = fakeRepository();
    const c = new WebshopLegalController(repo);
    await fill(c, LIVE);
    const locked = fakeRepository({ [LIVE]: NOW });
    const c2 = new WebshopLegalController(locked.repo);
    // copy from the (to be locked) live version in the first store, then lock the original
    const view = await c.createVersion(
      create(
        "fogyasztobarat-jpnfmvh0-r2",
        "Fogyasztóbarát, 2027 tavaszi módosítás",
        LIVE,
      ),
      user,
    );
    const nv = view.versions.find(
      (v) => v.version === "fogyasztobarat-jpnfmvh0-r2",
    )!;
    assert.equal(nv.builtIn, false);
    assert.equal(nv.active, false);
    assert.equal(nv.locked, false);
    assert.equal(nv.label, "Fogyasztóbarát, 2027 tavaszi módosítás");
    assert.equal(nv.complete, true);
    assert.deepEqual(
      nv.blocks.map((b) => b.text),
      BLOCKS.map((b) => `A(z) ${b} szövege.`),
    );
    const edited = await c.save(
      "fogyasztobarat-jpnfmvh0-r2",
      "aszf",
      dto("Új ÁSZF."),
      user,
    );
    assert.equal(
      edited.versions.find((v) => v.version === "fogyasztobarat-jpnfmvh0-r2")!
        .blocks[0]!.text,
      "Új ÁSZF.",
    );
    // the original's text is untouched by the edit of the copy
    assert.equal(
      edited.versions.find((v) => v.version === LIVE)!.blocks[0]!.text,
      "A(z) aszf szövege.",
    );
    await assert.rejects(
      c2.save(LIVE, "aszf", dto("x"), user),
      ConflictException,
    );
  });

  it("a bad version id, an empty label, an existing id and an unknown copy source are refused", async () => {
    const { repo, versions } = fakeRepository();
    const c = new WebshopLegalController(repo);
    for (const id of [
      "AB-cd",
      "ab",
      "-abc",
      "ab cd",
      "__proto__",
      "ab_cd",
      "a".repeat(64),
    ])
      await assert.rejects(
        c.createVersion(create(id, "Címke"), user),
        BadRequestException,
        id,
      );
    await assert.rejects(
      c.createVersion(create("uj-verzio", "   "), user),
      BadRequestException,
    );
    await assert.rejects(
      c.createVersion(create(LIVE, "Ugyanaz"), user),
      ConflictException,
    );
    await assert.rejects(
      c.createVersion(create("constructor", "Prototípus"), user),
      BadRequestException,
    );
    await assert.rejects(
      c.createVersion(create("uj-verzio", "Címke", "nincs-ilyen"), user),
      NotFoundException,
    );
    assert.equal(versions.size, 3);
  });
});

describe("WebshopLegalController: the active version", () => {
  it("only a complete, non-test version can be made active, and the activation moves (never two active)", async () => {
    const { repo, versions } = fakeRepository();
    const c = new WebshopLegalController(repo);
    await assert.rejects(
      c.activate(activate(OLD)),
      (e: unknown) =>
        e instanceof ConflictException &&
        /Általános szerződési feltételek/.test(e.message),
    );
    await assert.rejects(c.activate(activate(TEST)), BadRequestException);
    await assert.rejects(
      c.activate(activate("nincs-ilyen")),
      NotFoundException,
    );
    await assert.rejects(
      c.activate(activate("constructor")),
      NotFoundException,
    );
    assert.deepEqual(
      [...versions.values()].filter((v) => v.active).map((v) => v.id),
      [LIVE],
    );
    await fill(c, OLD);
    const view = await c.activate(activate(OLD));
    assert.deepEqual(
      view.versions.filter((v) => v.active).map((v) => v.version),
      [OLD],
    );
  });

  it("a version still carrying a saved open mark is not activatable", async () => {
    const { repo } = fakeRepository();
    const c = new WebshopLegalController(repo);
    await fill(c, OLD);
    await c.save(OLD, "aszf", dto("Vázlat. [KITÖLTENDŐ: x]"), user);
    await assert.rejects(c.activate(activate(OLD)), ConflictException);
  });
});

describe("WebshopLegalActiveController (what the commerce reads)", () => {
  it("answers the active version with whether it is complete and locked; null when none is marked", async () => {
    const { repo, versions } = fakeRepository();
    const read = () => new WebshopLegalActiveController(repo).activeVersion();
    assert.deepEqual(await read(), {
      version: LIVE,
      complete: false,
      locked: false,
    });
    await fill(new WebshopLegalController(repo), LIVE);
    assert.deepEqual(await read(), {
      version: LIVE,
      complete: true,
      locked: false,
    });
    versions.set(LIVE, { ...versions.get(LIVE)!, firstUsedAt: NOW });
    assert.deepEqual(await read(), {
      version: LIVE,
      complete: true,
      locked: true,
    });
    for (const [k, v] of versions) versions.set(k, { ...v, active: false });
    assert.deepEqual(await read(), {
      version: null,
      complete: false,
      locked: false,
    });
  });
});
