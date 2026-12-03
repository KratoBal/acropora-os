import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ARTICLE_SLUG } from "@acropora/types";

import {
  draftSourcesOf,
  sourceLine,
  unverifiedArticleDraft,
  UNVERIFIED_SOURCES_MAX,
} from "./research-draft-article.js";

/*
  ELLENŐRIZETLEN KUTATÁSI VÁZLATBÓL CIKKVÁZLAT (kártya 77f91576, R3). MI PIROSÍT: ha az állítás-jelölő (`[[claim:c1]]`) a
  cikk szövegébe kerül; ha a modell-szöveg HTML-ként kerül a törzsbe; ha a források listája elmarad vagy korlát nélkül nő; ha
  a slug nem érvényes webcím; ha egy rossz alakú forrás-sor elvágja a listát.
*/
const draft = (over = {}) =>
  unverifiedArticleDraft({
    question: "Mennyi foszfát ideális egy SPS-akváriumban?",
    summary:
      "A foszfát 0,03 mg/l alatt nem lassítja a meszesedést [[claim:c1]]. A <b>magas</b> érték & a sok tápanyag kockázatos [[claim:c2]].\n\nA terepi adatok iránya ugyanez.",
    sources: [
      {
        title: "Phosphate and calcification.",
        authors: ["Kovács A", "Nagy B"],
        year: 2021,
        venue: "Coral Reefs",
      },
      {
        title: "Nutrients in reef tanks",
        authors: [],
        year: null,
        venue: null,
      },
    ],
    slugSuffix: "cmx2ytzb528t8qt079xa91d1f",
    ...over,
  });

describe("unverifiedArticleDraft", () => {
  it("the summary's paragraphs without the claim markers, escaped, then the sources", () => {
    const d = draft();
    assert.doesNotMatch(d.bodyHtml, /\[\[claim:/);
    assert.match(
      d.bodyHtml,
      /^<p>A foszfát 0,03 mg\/l alatt nem lassítja a meszesedést\. A &lt;b&gt;magas&lt;\/b&gt; érték &amp; a sok tápanyag kockázatos\.<\/p><p>A terepi adatok iránya ugyanez\.<\/p>/,
    );
    assert.match(
      d.bodyHtml,
      /<h2>Források<\/h2><ul><li>Kovács A és mtsai, 2021: Phosphate and calcification\. Coral Reefs\.<\/li><li>Szerző nélkül, év nélkül: Nutrients in reef tanks\.<\/li><\/ul>$/,
    );
    assert.doesNotMatch(d.bodyHtml, /<b>/);
  });

  it("the question is the title, the summary's first sentence the excerpt, the slug a valid web address", () => {
    const d = draft();
    assert.equal(d.title, "Mennyi foszfát ideális egy SPS-akváriumban?");
    assert.equal(
      d.excerpt,
      "A foszfát 0,03 mg/l alatt nem lassítja a meszesedést.",
    );
    assert.match(d.slug, ARTICLE_SLUG);
    assert.ok(d.slug.endsWith("9xa91d1f"));
  });

  it("CONTROL: no sources, no list; at most ten sources", () => {
    assert.doesNotMatch(draft({ sources: [] }).bodyHtml, /<h2>|<ul>/);
    const many = Array.from({ length: 15 }, (_, i) => ({
      title: `Forrás ${i}`,
      authors: ["A"],
      year: 2020,
      venue: null,
    }));
    const items = draft({ sources: many }).bodyHtml.match(/<li>/g) ?? [];
    assert.equal(items.length, UNVERIFIED_SOURCES_MAX);
  });
});

describe("sourceLine and draftSourcesOf", () => {
  it("one author by name, more as 'és mtsai'", () => {
    assert.equal(
      sourceLine({ title: "T", authors: ["X Y"], year: 2019, venue: "V." }),
      "X Y, 2019: T. V.",
    );
  });

  it("reads the stored JSON, skipping what is not a source", () => {
    assert.deepEqual(
      draftSourcesOf([
        { title: "Jó", authors: ["A", 3], year: 2020, venue: "V", doi: "x" },
        { authors: ["cím nélkül"] },
        null,
        "szöveg",
      ]),
      [{ title: "Jó", authors: ["A"], year: 2020, venue: "V" }],
    );
    assert.deepEqual(draftSourcesOf({ not: "a list" }), []);
  });
});
