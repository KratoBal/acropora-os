import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  brandTemplateErrors,
  contrastWithWhite,
  isBrandImageUrl,
} from "./brand-template.js";

/*
  THE BRAND PAGE TEMPLATE'S RULES (card 15b5ad54). What turns these red: one of the four brands' colours refused; a weak colour (the Modern Reef
  orange, 2.2:1) or a malformed one accepted; an http or foreign-host picture accepted when the webshop's prefix is set; a dot-dot path that leaves
  the prefix accepted; a missing alt, five facts, four pictures, a long tagline accepted; an absent key judged (it means "unchanged").
*/
const PREFIX = "https://commerce.example/static";
const pic = { url: `${PREFIX}/a.jpg`, alt: "Labor" };

describe("brandTemplateErrors", () => {
  it("nothing given is nothing wrong (every field is optional), and null clears", () => {
    assert.deepEqual(brandTemplateErrors({}), []);
    assert.deepEqual(
      brandTemplateErrors({
        accentColor: null,
        heroImageUrl: null,
        tagline: null,
        facts: null,
        gallery: null,
        categoryImages: null,
      }),
      [],
    );
  });

  it("the four brands' colours pass; a weak one and a malformed one do not", () => {
    for (const hex of ["#6b2f8f", "#1c5d8c", "#4a5159", "#1a4a86"])
      assert.deepEqual(brandTemplateErrors({ accentColor: hex }), [], hex);
    assert.ok(contrastWithWhite("#ff9500") < 4.5);
    assert.equal(brandTemplateErrors({ accentColor: "#ff9500" }).length, 1);
    for (const bad of ["lila", "#fff", "6b2f8f", "#1234567"])
      assert.equal(brandTemplateErrors({ accentColor: bad }).length, 1, bad);
  });

  it("black is 21:1, white 1:1", () => {
    assert.ok(Math.abs(contrastWithWhite("#000000") - 21) < 0.1);
    assert.ok(Math.abs(contrastWithWhite("#ffffff") - 1) < 0.001);
  });

  it("pictures: https only, and under the webshop's prefix when it is known (normalised, so a dot-dot path or another port fails)", () => {
    assert.equal(isBrandImageUrl("https://img.example/a.jpg"), true);
    assert.equal(isBrandImageUrl("http://img.example/a.jpg"), false);
    assert.equal(isBrandImageUrl("javascript:alert(1)"), false);
    assert.equal(isBrandImageUrl("data:image/png;base64,AAAA"), false);
    assert.equal(isBrandImageUrl(`${PREFIX}/a.jpg`, PREFIX), true);
    assert.equal(
      isBrandImageUrl("https://img.evil.example/a.jpg", PREFIX),
      false,
    );
    assert.equal(
      isBrandImageUrl("https://commerce.example/staticx/a.jpg", PREFIX),
      false,
    );
    assert.equal(
      isBrandImageUrl("https://commerce.example/static/../admin/a.jpg", PREFIX),
      false,
    );
    assert.equal(
      isBrandImageUrl("https://commerce.example:8443/static/a.jpg", PREFIX),
      false,
    );
    assert.equal(
      isBrandImageUrl("https://commerce.example/static/x/../a.jpg", PREFIX),
      true,
    );
    // a srcset-shaped value is TWO addresses to a browser: refused whole (whitespace and a comma list); so is any whitespace
    assert.equal(
      isBrandImageUrl(
        "https://commerce.example/static/a.jpg 1x, https://evil.example/p.gif 2x",
        PREFIX,
      ),
      false,
    );
    assert.equal(
      isBrandImageUrl("https://commerce.example/static/a.jpg\n", PREFIX),
      false,
    );
    assert.equal(
      isBrandImageUrl("https://commerce.example/static/a b.jpg", PREFIX),
      false,
    );
    assert.equal(
      brandTemplateErrors(
        { heroImageUrl: "https://img.evil.example/h.jpg" },
        { imagePrefix: PREFIX },
      ).length,
      1,
    );
    assert.equal(
      brandTemplateErrors({ heroImageMobileUrl: "http://x.y/h.jpg" }).length,
      1,
    );
  });

  it("the lists are capped and complete: facts, gallery (alt required), category pictures, tagline", () => {
    const fact = { value: "2000", label: "alapítva" };
    assert.deepEqual(
      brandTemplateErrors({ facts: [fact, fact, fact, fact] }),
      [],
    );
    assert.equal(
      brandTemplateErrors({ facts: [fact, fact, fact, fact, fact] }).length,
      1,
    );
    assert.equal(
      brandTemplateErrors({ facts: [{ value: "", label: "x" }] }).length,
      1,
    );
    assert.equal(
      brandTemplateErrors({ facts: [{ value: "x".repeat(41), label: "x" }] })
        .length,
      1,
    );
    assert.deepEqual(
      brandTemplateErrors(
        { gallery: [pic, pic, pic] },
        { imagePrefix: PREFIX },
      ),
      [],
    );
    assert.equal(
      brandTemplateErrors({ gallery: [pic, pic, pic, pic] }).length,
      1,
    );
    assert.equal(
      brandTemplateErrors({ gallery: [{ url: pic.url, alt: "" }] }).length,
      1,
    );
    assert.equal(
      brandTemplateErrors({ gallery: [{ url: pic.url, alt: "  " }] }).length,
      1,
    );
    assert.equal(
      brandTemplateErrors({ gallery: [{ url: "http://x.y/a.jpg", alt: "a" }] })
        .length,
      1,
    );
    assert.deepEqual(
      brandTemplateErrors({ categoryImages: { so: pic.url } }),
      [],
    );
    assert.equal(
      brandTemplateErrors({ categoryImages: { so: "http://x.y/a.jpg" } })
        .length,
      1,
    );
    assert.equal(
      brandTemplateErrors({
        categoryImages: Object.fromEntries(
          Array.from({ length: 51 }, (_, i) => [`k${i}`, pic.url]),
        ),
      }).length,
      1,
    );
    assert.equal(brandTemplateErrors({ tagline: "x".repeat(140) }).length, 0);
    assert.equal(brandTemplateErrors({ tagline: "x".repeat(141) }).length, 1);
  });

  it("an error is a Hungarian sentence the editor can show as it is", () => {
    const [message] = brandTemplateErrors({ accentColor: "#ff9500" });
    assert.match(message!, /^A márka színe túl világos/);
    assert.match(message!, /4\.5:1/);
  });
});
