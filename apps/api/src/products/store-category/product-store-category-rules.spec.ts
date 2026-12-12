import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  checkStoreCategoryAssignments,
  storeCategoryLabel,
} from "./product-store-category-rules.js";

/**
 * A TERMÉK WEBSHOP-KATEGÓRIÁINAK SZABÁLYA (kártya 94f8e5d0, S2b). MI PIROSÍT: ha tíznél több kategória átmegy; ha egy kategória kétszer szerepelhet; ha elsődleges nélküli vagy kétszer elsődleges lista átmegy;
 * ha ismeretlen vagy inaktív kategória átmegy; ha az üres lista (törlés) tiltott lenne; ha a címke a szülő nélkül írná ki a nevet, vagy a körkörös szülő-lánc megakasztaná.
 */
const TREE = new Map([
  ["a", { isActive: true }],
  ["b", { isActive: true }],
  ["off", { isActive: false }],
  ...Array.from(
    { length: 12 },
    (_, i) => [`c${i}`, { isActive: true }] as const,
  ),
]);
const item = (storeCategoryId: string, isPrimary = false) => ({
  storeCategoryId,
  isPrimary,
});

describe("checkStoreCategoryAssignments", () => {
  it("one primary and others: allowed; the empty list is allowed (it clears)", () => {
    assert.equal(
      checkStoreCategoryAssignments([item("a", true), item("b")], TREE),
      null,
    );
    assert.equal(checkStoreCategoryAssignments([], TREE), null);
  });

  it("a list without a primary, or with two, is refused", () => {
    assert.equal(
      checkStoreCategoryAssignments([item("a"), item("b")], TREE),
      "NO_PRIMARY",
    );
    assert.equal(
      checkStoreCategoryAssignments([item("a", true), item("b", true)], TREE),
      "MANY_PRIMARY",
    );
  });

  it("the same category twice is refused", () => {
    assert.equal(
      checkStoreCategoryAssignments([item("a", true), item("a")], TREE),
      "DUPLICATE",
    );
  });

  it("an unknown or an inactive category is refused", () => {
    assert.equal(
      checkStoreCategoryAssignments([item("nincs", true)], TREE),
      "UNKNOWN_CATEGORY",
    );
    assert.equal(
      checkStoreCategoryAssignments([item("off", true)], TREE),
      "INACTIVE_CATEGORY",
    );
  });

  it("ten are allowed, eleven are refused", () => {
    const ten = Array.from({ length: 10 }, (_, i) => item(`c${i}`, i === 0));
    assert.equal(checkStoreCategoryAssignments(ten, TREE), null);
    assert.equal(
      checkStoreCategoryAssignments([...ten, item("c10")], TREE),
      "TOO_MANY",
    );
  });
});

describe("storeCategoryLabel", () => {
  const rows = new Map([
    ["root", { name: "Akvarisztika", parentId: null }],
    ["kid", { name: "Vízkezelés", parentId: "root" }],
    ["x", { name: "X", parentId: "y" }],
    ["y", { name: "Y", parentId: "x" }],
  ]);
  it("writes the whole path from the root", () => {
    assert.equal(storeCategoryLabel("kid", rows), "Akvarisztika › Vízkezelés");
    assert.equal(storeCategoryLabel("root", rows), "Akvarisztika");
  });
  it("a circular parent chain stops instead of hanging", () => {
    assert.equal(storeCategoryLabel("x", rows), "Y › X");
  });
});
