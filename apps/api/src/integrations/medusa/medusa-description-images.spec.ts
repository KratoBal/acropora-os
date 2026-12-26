import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  rewriteSavedImageSources,
  SAVED_IMAGE_COPIES,
} from "./medusa-description-images.js";

const URL1 = "https://shop.unas.hu/shop_ordered/47679/pic/catalog-07.jpeg";

describe("the saved copies of the old description images", () => {
  it("maps the six known addresses to the shop's own path", () => {
    assert.equal(Object.keys(SAVED_IMAGE_COPIES).length, 6);
    for (const copy of Object.values(SAVED_IMAGE_COPIES))
      assert.match(copy, /^\/images\/leiras\/unas-[\w.-]+$/);
  });

  it("rewrites the src of an img, in https, http and protocol-relative form, keeping the other attributes", () => {
    const html = [
      `<p><img alt="a" src="${URL1}" width="10"></p>`,
      `<img src='http://shop.unas.hu/shop_ordered/47679/pic/catalog-07.jpeg'>`,
      `<img src="//shop.unas.hu/shop_ordered/47679/pic/catalog-07.jpeg" alt="b">`,
    ].join("");
    const result = rewriteSavedImageSources(html);
    assert.equal(result.rewritten, 3);
    assert.equal(
      result.text,
      [
        `<p><img alt="a" src="/images/leiras/unas-catalog-07.jpeg" width="10"></p>`,
        `<img src='/images/leiras/unas-catalog-07.jpeg'>`,
        `<img src="/images/leiras/unas-catalog-07.jpeg" alt="b">`,
      ].join(""),
    );
  });

  it("rewrites the address with the double extension", () => {
    assert.equal(
      rewriteSavedImageSources(
        `<img src="https://shop.unas.hu/shop_ordered/47679/pic/aquaforest-bio-sand-75kg.jpg.png">`,
      ).text,
      `<img src="/images/leiras/unas-aquaforest-bio-sand-75kg.png">`,
    );
  });

  it("leaves an unknown address, a third party's image and a link alone", () => {
    const html =
      `<img src="https://shop.unas.hu/shop_ordered/47679/pic/other.png">` +
      `<img src="https://www.marine-aquatics.eu/x.jpg">` +
      `<a href="${URL1}">link</a>`;
    const result = rewriteSavedImageSources(html);
    assert.equal(result.rewritten, 0);
    assert.equal(result.text, html);
  });

  it("is idempotent and passes null through", () => {
    const once = rewriteSavedImageSources(`<img src="${URL1}">`);
    const twice = rewriteSavedImageSources(once.text);
    assert.equal(twice.rewritten, 0);
    assert.equal(twice.text, once.text);
    assert.deepEqual(rewriteSavedImageSources(null), {
      text: null,
      rewritten: 0,
    });
  });

  it("rewrites the src and not a data-src that stands before it", () => {
    const html = `<img data-src="${URL1}" src="${URL1}">`;
    const result = rewriteSavedImageSources(html);
    assert.equal(result.rewritten, 1);
    assert.equal(
      result.text,
      `<img data-src="${URL1}" src="/images/leiras/unas-catalog-07.jpeg">`,
    );
  });

  it("does not take a prototype property for a table entry", () => {
    const html = `<img src="constructor"><img src="toString">`;
    assert.equal(rewriteSavedImageSources(html).rewritten, 0);
  });
});
