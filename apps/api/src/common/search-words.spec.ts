import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { everyWordIn, SEARCH_WORD_LIMIT, searchWords } from "./search-words.js";

/*
  THE TERM'S WORDS (card 2c24953c). WHAT TURNS IT RED: a double, a no-break or an edge space that survives into a word or makes an
  empty word; a zero-width character left in a word; a word repeated; an empty term that yields a word; the limit not holding.
*/
describe("searchWords", () => {
  it("splits on any whitespace run, the no-break space too, and drops the empty pieces", () => {
    assert.deepEqual(searchWords("  Red  Sea\u00a0Coral\tPro \n"), [
      "Red",
      "Sea",
      "Coral",
      "Pro",
    ]);
  });

  it("drops the zero-width and other invisible format characters from the term", () => {
    assert.deepEqual(searchWords("Aqua\u200bforest \ufeffAB\u2060+"), [
      "Aquaforest",
      "AB+",
    ]);
  });

  it("gives no word for an empty, blank or missing term", () => {
    for (const term of ["", "   ", "\u200b", "\u00a0 ", null, undefined])
      assert.deepEqual(searchWords(term), [], JSON.stringify(term));
  });

  it("keeps a repeated word once, and at most the limit", () => {
    assert.deepEqual(searchWords("só só"), ["só"]);
    const many = Array.from(
      { length: SEARCH_WORD_LIMIT + 3 },
      (_, i) => `w${i}`,
    );
    assert.equal(searchWords(many.join(" ")).length, SEARCH_WORD_LIMIT);
  });
});

describe("everyWordIn", () => {
  it("one AND member per word, the fields OR-ed inside", () => {
    assert.deepEqual(
      everyWordIn(["red", "sea"], (word) => [{ name: word }, { sku: word }]),
      [
        { OR: [{ name: "red" }, { sku: "red" }] },
        { OR: [{ name: "sea" }, { sku: "sea" }] },
      ],
    );
    assert.deepEqual(
      everyWordIn([], (word) => [{ name: word }]),
      [],
    );
  });
});
