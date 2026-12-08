import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  formatMediaTagTerms,
  mediaFileNameSortKey,
  mediaTagTermKeys,
  parseMediaTagTerms,
} from "./media-tag-expression.js";
import { mediaTaxonWithDescendants } from "./media-tags.js";

/** A tag expression (card 5fe0bd74): the text the web writes and the API reads, the keys each term finds, and the file-name order key. */
describe("parseMediaTagTerms and formatMediaTagTerms", () => {
  it("reads the terms in their order, each once, and writes them back the same", () => {
    const terms = parseMediaTagTerms(
      "TAXON:ACROPORA, SCENE:AKVARIUM,TAXON:ACROPORA",
    );
    assert.deepEqual(terms, [
      { kind: "TAXON", key: "ACROPORA" },
      { kind: "SCENE", key: "AKVARIUM" },
    ]);
    assert.equal(formatMediaTagTerms(terms!), "TAXON:ACROPORA,SCENE:AKVARIUM");
  });

  it("refuses an empty list, an empty term, a wrong shape, an unknown kind and more than ten terms", () => {
    for (const text of [
      "",
      "TAXON:ACROPORA,",
      "taxon:acropora",
      "TAXON",
      "COLOR:RED",
    ])
      assert.equal(parseMediaTagTerms(text), null, text);
    const eleven = Array.from({ length: 11 }, (_, i) => `SCENE:K${i}`).join(
      ",",
    );
    assert.equal(parseMediaTagTerms(eleven), null);
    const ten = Array.from({ length: 10 }, (_, i) => `SCENE:K${i}`).join(",");
    assert.equal(parseMediaTagTerms(ten)!.length, 10);
  });
});

describe("mediaTagTermKeys", () => {
  it("a taxon finds everything under it; another kind its own key when it is on the list; an unknown key nothing", () => {
    assert.deepEqual(
      mediaTagTermKeys({ kind: "TAXON", key: "ACROPORA" }),
      mediaTaxonWithDescendants("ACROPORA"),
    );
    assert.ok(
      mediaTagTermKeys({ kind: "TAXON", key: "ACROPORA" }).includes(
        "ACROPORA_TENUIS",
      ),
    );
    assert.deepEqual(mediaTagTermKeys({ kind: "EQUIPMENT", key: "LEHABZO" }), [
      "LEHABZO",
    ]);
    assert.deepEqual(
      mediaTagTermKeys({ kind: "EQUIPMENT", key: "KITALALT" }),
      [],
    );
  });
});

describe("mediaFileNameSortKey", () => {
  it("orders as a person reads: case and accents off, numbers by value", () => {
    const names = [
      "IMG_10.JPG",
      "img_9.jpg",
      "Ábra.png",
      "abra2.png",
      "abra10.png",
      "Akvarium.jpg",
    ];
    const sorted = [...names].sort((a, b) => {
      const ka = mediaFileNameSortKey(a);
      const kb = mediaFileNameSortKey(b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    assert.deepEqual(sorted, [
      "Ábra.png",
      "abra2.png",
      "abra10.png",
      "Akvarium.jpg",
      "img_9.jpg",
      "IMG_10.JPG",
    ]);
  });
});
