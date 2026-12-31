import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { describeFromUnas, main } from "./store-category-from-unas.cli.js";
import {
  fromUnasBlocked,
  storeTreeFromUnas,
  type FromUnasInput,
} from "./store-category-from-unas.js";

/*
  THE STORE TREE FROM THE UNAS TREE (slice 4, card adf9ee85). WHAT TURNS RED: a slug that is not today's shop handle (the colliding
  name without its parent suffix, or the accent kept); a child listed before its parent (the loader resolves a new parent by slug);
  an already mapped UNAS category or an already assigned product in the file (a second run would overwrite what was edited in the OS);
  a new slug that another store category holds not stopping the file; a product without a SKU or with only deliberately unmapped
  categories listed; the primary not first; the CLI writing a file when it is blocked.
*/
const tree = [
  { id: "u-root", name: "Termékek", parentId: null },
  { id: "u-tech", name: "Technika", parentId: "u-root" },
  { id: "u-led", name: "LED lámpák", parentId: "u-tech" },
  // the same name under two parents: both take their parent's name into the title
  { id: "u-kieg-a", name: "Kiegészítők", parentId: "u-tech" },
  { id: "u-viz", name: "Vízkezelés", parentId: "u-root" },
  { id: "u-kieg-b", name: "Kiegészítők", parentId: "u-viz" },
];
const base = (over: Partial<FromUnasInput> = {}): FromUnasInput => ({
  categories: tree,
  links: [
    { productId: "p1", categoryId: "u-tech", isPrimary: false, sortOrder: 2 },
    { productId: "p1", categoryId: "u-led", isPrimary: true, sortOrder: 5 },
    {
      productId: "p2",
      categoryId: "u-kieg-b",
      isPrimary: false,
      sortOrder: null,
    },
    { productId: "p3", categoryId: "u-led", isPrimary: true, sortOrder: null },
  ],
  skuByProduct: new Map([
    ["p1", "SKU-1"],
    ["p2", "SKU-2"],
  ]),
  mapped: new Map(),
  existingSlugs: new Set(),
  productsWithStoreCategory: new Set(),
  ...over,
});

describe("storeTreeFromUnas", () => {
  it("the first run: every category with today's handle, parents first; the products by SKU, primary first", () => {
    const { file, report } = storeTreeFromUnas(base());
    assert.deepEqual(
      {
        categories: file.categories.map((c) => [c.slug, c.name, c.parent]),
        products: file.products,
        mappings: file.unasMappings.map((m) => [
          m.unasCategoryId,
          m.storeCategory,
        ]),
        report: [
          report.newCategories,
          report.newProducts,
          report.productsWithoutSku,
          fromUnasBlocked(report),
        ],
      },
      {
        categories: [
          ["termekek", "Termékek", null],
          ["technika", "Technika", "termekek"],
          ["vizkezeles", "Vízkezelés", "termekek"],
          ["kiegeszitok-technika", "Kiegészítők", "technika"],
          ["kiegeszitok-vizkezeles", "Kiegészítők", "vizkezeles"],
          ["led-lampak", "LED lámpák", "technika"],
        ],
        products: [
          {
            sku: "SKU-1",
            categories: ["led-lampak", "technika"],
            primary: "led-lampak",
          },
          {
            sku: "SKU-2",
            categories: ["kiegeszitok-vizkezeles"],
            primary: "kiegeszitok-vizkezeles",
          },
        ],
        mappings: [
          ["u-root", "termekek"],
          ["u-tech", "technika"],
          ["u-viz", "vizkezeles"],
          ["u-kieg-a", "kiegeszitok-technika"],
          ["u-kieg-b", "kiegeszitok-vizkezeles"],
          ["u-led", "led-lampak"],
        ],
        report: [6, 2, 1, false],
      },
    );
  });

  it("a later run takes only what is new; a deliberately unmapped category drops out of a product", () => {
    const later = storeTreeFromUnas(
      base({
        categories: [
          ...tree,
          { id: "u-uj", name: "Új kategória", parentId: "u-tech" },
        ],
        mapped: new Map<string, string | null>([
          ["u-root", "termekek"],
          ["u-tech", "technika-atnevezve"],
          ["u-viz", "vizkezeles"],
          ["u-kieg-a", "kiegeszitok-technika"],
          ["u-kieg-b", null],
          ["u-led", "led-lampak"],
        ]),
        existingSlugs: new Set([
          "termekek",
          "technika-atnevezve",
          "vizkezeles",
          "kiegeszitok-technika",
          "led-lampak",
        ]),
        productsWithStoreCategory: new Set(["p1"]),
      }),
    );
    assert.deepEqual(
      {
        categories: later.file.categories,
        products: later.file.products,
        report: [
          later.report.newCategories,
          later.report.newProducts,
          later.report.productsWithoutStoreCategory,
        ],
      },
      {
        // the new one hangs under its parent's CURRENT store slug (renamed in the OS)
        categories: [
          {
            slug: "uj-kategoria",
            name: "Új kategória",
            parent: "technika-atnevezve",
          },
        ],
        products: [],
        report: [1, 0, 1],
      },
    );
  });

  it("a new slug another store category holds blocks the file, and so do two new categories with one slug", () => {
    const conflict = storeTreeFromUnas(
      base({ existingSlugs: new Set(["led-lampak"]) }),
    );
    const duplicate = storeTreeFromUnas(
      base({
        categories: [
          ...tree,
          { id: "u-led-2", name: "LED-lámpák", parentId: "u-tech" },
        ],
      }),
    );
    assert.deepEqual(
      {
        conflict: [conflict.report.conflicts, fromUnasBlocked(conflict.report)],
        duplicate: [
          duplicate.report.duplicateSlugs,
          fromUnasBlocked(duplicate.report),
        ],
      },
      {
        conflict: [[{ unasCategoryId: "u-led", slug: "led-lampak" }], true],
        duplicate: [["led-lampak"], true],
      },
    );
  });
});

// barracuda 71725: the two by-design effects, counted and listed, so they are seen before the live run
describe("the report's two by-design effects", () => {
  it("counts the assigned products that got a new UNAS category, and lists every product whose primary moved to the next one", () => {
    const { file, report } = storeTreeFromUnas(
      base({
        categories: [...tree, { id: "u-uj", name: "Új", parentId: "u-tech" }],
        links: [
          {
            productId: "p1",
            categoryId: "u-led",
            isPrimary: true,
            sortOrder: null,
          },
          {
            productId: "p1",
            categoryId: "u-tech",
            isPrimary: false,
            sortOrder: null,
          },
          // p2 already has store categories: the new UNAS category does not move it
          {
            productId: "p2",
            categoryId: "u-uj",
            isPrimary: true,
            sortOrder: null,
          },
          {
            productId: "p3",
            categoryId: "u-viz",
            isPrimary: true,
            sortOrder: null,
          },
        ],
        skuByProduct: new Map([
          ["p1", "SKU-1"],
          ["p2", "SKU-2"],
          ["p3", "SKU-3"],
        ]),
        mapped: new Map<string, string | null>([
          ["u-root", "termekek"],
          ["u-tech", "technika"],
          ["u-led", null],
          ["u-viz", "vizkezeles"],
          ["u-kieg-a", "kiegeszitok-technika"],
          ["u-kieg-b", "kiegeszitok-vizkezeles"],
        ]),
        existingSlugs: new Set([
          "termekek",
          "technika",
          "vizkezeles",
          "kiegeszitok-technika",
          "kiegeszitok-vizkezeles",
        ]),
        productsWithStoreCategory: new Set(["p2"]),
      }),
    );
    const text = describeFromUnas(report);
    assert.deepEqual(
      {
        products: file.products.map((p) => [p.sku, p.primary]),
        kept: report.keptWithNewUnasCategory,
        shifted: report.primaryShifted,
        keptLine: text.includes(
          "1 termek uj UNAS-kategoriat kapott, a bolti besorolasa nem valtozott",
        ),
        shiftedLines:
          text.includes("ELSODLEGES ATCSUSZOTT (1 termek)") &&
          text.includes("  SKU-1: UNAS u-led -> technika"),
      },
      {
        products: [
          ["SKU-1", "technika"],
          ["SKU-3", "vizkezeles"],
        ],
        kept: 1,
        shifted: [
          { sku: "SKU-1", unasPrimaryId: "u-led", storePrimary: "technika" },
        ],
        keptLine: true,
        shiftedLines: true,
      },
    );
  });

  it("an unmoved primary and a product without new UNAS categories are not counted", () => {
    const { report } = storeTreeFromUnas(base());
    assert.deepEqual(
      [report.keptWithNewUnasCategory, report.primaryShifted],
      [0, []],
    );
  });
});

describe("the from-unas CLI", () => {
  const db = (existingSlugs: string[] = []) =>
    ({
      category: { findMany: async () => tree },
      productCategory: { findMany: async () => base().links },
      productVariant: {
        findMany: async () => [
          { productId: "p1", sku: "SKU-1" },
          { productId: "p1", sku: "SKU-1B" },
        ],
      },
      unasCategoryMapping: { findMany: async () => [] },
      storeCategory: {
        findMany: async () => existingSlugs.map((slug) => ({ slug })),
      },
      storeCategoryProduct: { findMany: async () => [] },
    }) as never;
  const io = () => {
    const lines: string[] = [];
    return {
      lines,
      out: {
        stdout: (v: string) => lines.push(v),
        stderr: (v: string) => lines.push(v),
      },
    };
  };

  it("writes the load file with the oldest SKU and names the next step; a conflict writes nothing and exits 1", async () => {
    const written: { path: string; content: string }[] = [];
    const ok = io();
    const code = await main(
      ["/tmp/fa.json"],
      ok.out,
      db(),
      async (path, content) => {
        written.push({ path, content });
      },
    );
    const blocked = io();
    const blockedCode = await main(
      ["/tmp/fa2.json"],
      blocked.out,
      db(["termekek"]),
      async (path, content) => {
        written.push({ path, content });
      },
    );
    const usage = io();
    assert.deepEqual(
      {
        code,
        paths: written.map((w) => w.path),
        skus: JSON.parse(written[0]!.content).products.map(
          (p: { sku: string }) => p.sku,
        ),
        nextStep: ok.lines
          .join("")
          .includes("store-category-load.cli.js /tmp/fa.json"),
        blockedCode,
        blockedSays: blocked.lines
          .join("")
          .includes("UTKOZES: a slug mar egy masik bolti kategoriae: termekek"),
        usage: await main([], usage.out, db()),
      },
      {
        code: 0,
        paths: ["/tmp/fa.json"],
        skus: ["SKU-1"],
        nextStep: true,
        blockedCode: 1,
        blockedSays: true,
        usage: 1,
      },
    );
  });
});
