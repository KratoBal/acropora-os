import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { splitSentences } from "@acropora/knowledge-base";
import { ARTICLE_SLUG } from "@acropora/types";

import { articleText } from "./article-citation.js";
import {
  conclusionArticleDraft,
  draftFormat,
  draftSlug,
  draftTitle,
} from "./conclusion-article-draft.js";

/*
  CIKKVÁZLAT JÓVÁHAGYOTT KÖVETKEZTETÉSBŐL (kártya 77f91576, R2). MI PIROSÍT: ha egy hivatkozott mondat nincs a cikk szövegében a
  hivatkozás-ellenőrző saját bontása szerint (akkor a vázlat első mentésekor elveszne vagy elakadna); ha egy állítás-sor nem a saját
  állítására hivatkozik; ha a szöveg HTML-ként kerül a törzsbe; ha a slug nem érvényes webcím; ha ugyanaz a mondat kétszer hivatkozik
  ugyanarra.
*/
const CONCLUSION = {
  id: "concl-1",
  text: "Az SPS-akváriumban 0,03–0,08 mg/l foszfát mellett a meszesedés nem lassul. A magasabb érték kockázatos.",
  reasoning:
    "Három kontrollált vizsgálat egybehangzó. A terepi adatok iránya ugyanez.\n\nA <script> mérés & a laborérték eltérhet.",
};
const CLAIMS = [
  { id: "claim-a", title: "Kalcifikáció: csökken, 1–3 µmol/l PO₄ mellett" },
  { id: "claim-b", title: "Vázsűrűség: nem változik." },
];

const draft = (over = {}) =>
  conclusionArticleDraft({
    conclusion: CONCLUSION,
    claims: CLAIMS,
    slugSuffix: "cmx2ytzb528t8qt079xa91d1f",
    ...over,
  });

describe("conclusionArticleDraft", () => {
  it("every cited sentence stands in the article text exactly as the citation check splits it", () => {
    const d = draft();
    const present = new Set(
      splitSentences(
        articleText({
          title: d.title,
          excerpt: d.excerpt,
          bodyHtml: d.bodyHtml,
        }),
      ),
    );
    assert.ok(d.citations.length > 0);
    for (const c of d.citations) assert.ok(present.has(c.sentence), c.sentence);
  });

  it("the conclusion's and the reasoning's sentences cite the conclusion; each claim line cites its own claim", () => {
    const d = draft();
    const by = (target: string) =>
      d.citations.filter((c) => c.targetId === target).map((c) => c.sentence);
    assert.deepEqual(by("concl-1"), [
      "Az SPS-akváriumban 0,03–0,08 mg/l foszfát mellett a meszesedés nem lassul.",
      "A magasabb érték kockázatos.",
      "Három kontrollált vizsgálat egybehangzó.",
      "A terepi adatok iránya ugyanez.",
      "A <script> mérés & a laborérték eltérhet.",
    ]);
    assert.deepEqual(by("claim-a"), [
      "Kalcifikáció: csökken, 1–3 µmol/l PO₄ mellett.",
    ]);
    assert.deepEqual(by("claim-b"), ["Vázsűrűség: nem változik."]);
    assert.ok(
      d.citations.every((c) =>
        c.targetId === "concl-1" ? c.kind === "CONCLUSION" : c.kind === "CLAIM",
      ),
    );
  });

  it("the text goes in escaped, never as markup; the claims are a list under their own heading", () => {
    const d = draft();
    assert.match(
      d.bodyHtml,
      /A &lt;script&gt; mérés &amp; a laborérték eltérhet\./,
    );
    assert.doesNotMatch(d.bodyHtml, /<script>/);
    assert.match(
      d.bodyHtml,
      /<h2>A következtetés alapjai<\/h2><ul><li>Kalcifikáció: csökken, 1–3 µmol\/l PO₄ mellett\.<\/li><li>Vázsűrűség: nem változik\.<\/li><\/ul>$/,
    );
    assert.equal(d.excerpt, CONCLUSION.text);
  });

  it("CONTROL: without verified claims there is no list and no claim citation", () => {
    const d = draft({ claims: [] });
    assert.doesNotMatch(d.bodyHtml, /<h2>|<ul>/);
    assert.ok(d.citations.every((c) => c.kind === "CONCLUSION"));
  });

  it("CONTROL: the same sentence is cited once for the same target", () => {
    const d = draft({
      conclusion: { ...CONCLUSION, reasoning: CONCLUSION.text },
    });
    const keys = d.citations.map((c) => `${c.sentence}|${c.targetId}`);
    assert.equal(new Set(keys).size, keys.length);
  });
});

/*
  A VIDEÓ-FORGATÓKÖNYV (R4). MI PIROSÍT: ha a forgatókönyvben más mondat kap hivatkozást, mint a cikkben (a forrás-nyom a
  csatornától függene); ha egy hivatkozott mondat nincs a szövegben; ha a jelenetek sorrendje vagy alakja más; ha a jelenetcím
  sor eleji „N. ” jelet kap (a hivatkozás-ellenőrző listajelként levágná); ha a szöveg HTML-ként kerül be.
*/
describe("conclusionArticleDraft as a video script", () => {
  const script = (over = {}) => draft({ format: "VIDEO_SCRIPT", ...over });

  it("the same sentences cite the same targets as in the article, and each stands in the script's text", () => {
    const keys = (d: ReturnType<typeof draft>) =>
      d.citations.map((c) => `${c.kind}|${c.targetId}|${c.sentence}`).sort();
    const s = script();
    assert.deepEqual(keys(s), keys(draft()));
    const present = new Set(
      splitSentences(
        articleText({
          title: s.title,
          excerpt: s.excerpt,
          bodyHtml: s.bodyHtml,
        }),
      ),
    );
    for (const c of s.citations) assert.ok(present.has(c.sentence), c.sentence);
  });

  it("three scenes as headings, the narration their paragraphs, escaped", () => {
    const s = script();
    assert.deepEqual(
      [...s.bodyHtml.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]),
      [
        "Jelenet 1: a következtetés",
        "Jelenet 2: az indoklás",
        "Jelenet 3: a következtetés alapjai",
      ],
    );
    assert.match(
      s.bodyHtml,
      /^<h2>Jelenet 1: a következtetés<\/h2><p>Az SPS-akváriumban/,
    );
    assert.match(
      s.bodyHtml,
      /<h2>Jelenet 3: a következtetés alapjai<\/h2><p>Kalcifikáció: csökken, 1–3 µmol\/l PO₄ mellett\.<\/p><p>Vázsűrűség: nem változik\.<\/p>$/,
    );
    assert.match(s.bodyHtml, /A &lt;script&gt; mérés &amp; a laborérték/);
    assert.doesNotMatch(s.bodyHtml, /<ul>|<script>/);
    // the scene titles are whole lines for the citation check, not cut as list markers
    const lines = splitSentences(
      articleText({ title: s.title, excerpt: s.excerpt, bodyHtml: s.bodyHtml }),
    );
    assert.ok(lines.includes("Jelenet 2: az indoklás"));
  });

  it("CONTROL: without verified claims the third scene is left out", () => {
    const s = script({ claims: [] });
    assert.doesNotMatch(s.bodyHtml, /Jelenet 3/);
    assert.ok(s.citations.every((c) => c.kind === "CONCLUSION"));
  });

  it("the request's format: missing is an article, an unknown value is refused", () => {
    assert.equal(draftFormat(undefined), "ARTICLE");
    assert.equal(draftFormat("VIDEO_SCRIPT"), "VIDEO_SCRIPT");
    assert.equal(draftFormat("FACEBOOK_POST"), null);
    assert.equal(draftFormat(1), null);
  });
});

describe("draftSlug and draftTitle", () => {
  it("an accentless, lower-case web address with the item's id at the end, always valid", () => {
    const slug = draftSlug(
      "Mennyi foszfát ideális egy SPS-akváriumban?",
      "cmx2YTZB528t8qt079xa91d1f",
    );
    assert.equal(slug, "mennyi-foszfat-idealis-egy-sps-akvariumban-9xa91d1f");
    assert.match(slug, ARTICLE_SLUG);
    assert.match(draftSlug("!!! ???", "abc"), ARTICLE_SLUG);
    assert.match(draftSlug("a".repeat(300), "abc"), ARTICLE_SLUG);
    assert.ok(draftSlug("a".repeat(300), "abc").length <= 120);
  });

  it("the title is the conclusion, at most 120 characters", () => {
    assert.equal(
      draftTitle("  Rövid  következtetés. "),
      "Rövid következtetés.",
    );
    const long = draftTitle("Hosszú ".repeat(40));
    assert.ok(long.length <= 120, String(long.length));
    assert.ok(long.endsWith("…"));
  });
});
