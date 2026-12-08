import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MEDIA_TAG_EXPRESSION_MAX_TERMS,
  MEDIA_TAXA,
  mediaTagExpressionMatches,
  mediaTagExpressionProblem,
  type MediaTagExpression,
  type MediaTagTerm,
} from "../index.js";

/**
 * THE COLLECTION'S EXPRESSION (card b4058c7e; the shape is nautilus's `MediaTagExpression`, card 5fe0bd74). WHAT TURNS IT RED: an expression that is not closed (an
 * unknown field, an unknown match, a key off the lists, a term twice, none or too many) passing; a taxon term not meeting the pictures tagged under it (a group
 * must find its species), or meeting a sibling; `any` and `all` confused; a tag of another kind meeting a term of the same key.
 */
const taxon = (key: string): MediaTagTerm => ({ kind: "TAXON", key });
const scene = (key: string): MediaTagTerm => ({ kind: "SCENE", key });
const any = (...terms: MediaTagTerm[]): MediaTagExpression => ({
  match: "any",
  terms,
});
const all = (...terms: MediaTagTerm[]): MediaTagExpression => ({
  match: "all",
  terms,
});

describe("mediaTagExpressionProblem", () => {
  it("accepts a one-term and a many-term expression, any and all, up to the ten distinct terms", () => {
    assert.equal(mediaTagExpressionProblem(any(taxon("SURGEONFISH"))), null);
    assert.equal(
      mediaTagExpressionProblem(all(taxon("SURGEONFISH"), scene("CLOSE_UP"))),
      null,
    );
    const ten = MEDIA_TAXA.slice(0, MEDIA_TAG_EXPRESSION_MAX_TERMS).map((t) =>
      taxon(t.key),
    );
    assert.equal(ten.length, MEDIA_TAG_EXPRESSION_MAX_TERMS);
    assert.equal(mediaTagExpressionProblem(any(...ten)), null);
  });

  it("refuses every shape that is not a closed expression", () => {
    const bad: Array<[unknown, RegExp]> = [
      [null, /is an object/],
      [[], /is an object/],
      ["any", /is an object/],
      [
        { match: "any", terms: [taxon("SURGEONFISH")], extra: 1 },
        /no field extra/,
      ],
      [{ match: "ANY", terms: [taxon("SURGEONFISH")] }, /all or any/],
      [{ match: "or", terms: [taxon("SURGEONFISH")] }, /all or any/],
      [{ terms: [taxon("SURGEONFISH")] }, /all or any/],
      [{ match: "any" }, /1 to 10 terms/],
      [{ match: "any", terms: [] }, /1 to 10 terms/],
      [{ match: "any", terms: "x" }, /1 to 10 terms/],
      [
        {
          match: "any",
          terms: [
            ...MEDIA_TAXA.slice(0, MEDIA_TAG_EXPRESSION_MAX_TERMS + 1).map(
              (t) => taxon(t.key),
            ),
          ],
        },
        /1 to 10 terms/,
      ],
      [{ match: "any", terms: [null] }, /is {kind, key}/],
      [{ match: "any", terms: [["TAXON", "SURGEONFISH"]] }, /is {kind, key}/],
      [
        {
          match: "any",
          terms: [{ kind: "TAXON", key: "SURGEONFISH", level: "GROUP" }],
        },
        /and nothing else/,
      ],
      [
        { match: "any", terms: [{ kind: "TAXON", key: "NOT_A_TAXON" }] },
        /not on the lists/,
      ],
      [
        { match: "any", terms: [{ kind: "PRODUCT", key: "SURGEONFISH" }] },
        /not on the lists/,
      ],
      [
        { match: "any", terms: [{ kind: "TAXON", key: "CLOSE_UP" }] },
        /not on the lists/,
      ],
      [
        { match: "any", terms: [{ kind: "TAXON", key: 7 }] },
        /not on the lists/,
      ],
      [any(taxon("SURGEONFISH"), taxon("SURGEONFISH")), /twice/],
    ];
    for (const [value, expected] of bad) {
      const problem = mediaTagExpressionProblem(value);
      assert.ok(
        problem && expected.test(problem),
        `${JSON.stringify(value)} -> ${problem}`,
      );
    }
  });

  it("a hostile field name is not echoed whole (40 characters at most)", () => {
    const problem = mediaTagExpressionProblem({
      match: "any",
      terms: [taxon("SURGEONFISH")],
      ["x".repeat(300)]: 1,
    });
    assert.ok(problem && problem.length < 120);
  });
});

describe("mediaTagExpressionMatches", () => {
  it("a taxon term is met by the picture's tag on it and on anything UNDER it, never on a sibling or on something above", () => {
    const group = any(taxon("SURGEONFISH"));
    assert.equal(
      mediaTagExpressionMatches(group, [taxon("SURGEONFISH")]),
      true,
    );
    assert.equal(
      mediaTagExpressionMatches(group, [taxon("ZEBRASOMA")]),
      true,
      "a genus of the group",
    );
    assert.equal(
      mediaTagExpressionMatches(group, [taxon("ZEBRASOMA_XANTHURUM")]),
      true,
      "a species under it",
    );
    assert.equal(
      mediaTagExpressionMatches(group, [taxon("ANGELFISH")]),
      false,
      "another group",
    );
    assert.equal(
      mediaTagExpressionMatches(group, [taxon("POMACANTHUS_IMPERATOR")]),
      false,
      "a species of another group",
    );
    // a species term is not met by its genus (the picture is only said to be some Zebrasoma)
    assert.equal(
      mediaTagExpressionMatches(any(taxon("ZEBRASOMA_XANTHURUM")), [
        taxon("ZEBRASOMA"),
      ]),
      false,
    );
    assert.equal(mediaTagExpressionMatches(group, []), false);
  });

  it("only a tag of the SAME kind meets a term", () => {
    assert.equal(
      mediaTagExpressionMatches(any(scene("CLOSE_UP")), [taxon("CLOSE_UP")]),
      false,
    );
    assert.equal(
      mediaTagExpressionMatches(any(scene("CLOSE_UP")), [scene("CLOSE_UP")]),
      true,
    );
  });

  it("any needs one term met, all needs every one", () => {
    const tags = [taxon("ZEBRASOMA"), scene("SHOP")];
    assert.equal(
      mediaTagExpressionMatches(
        any(taxon("SURGEONFISH"), scene("CLOSE_UP")),
        tags,
      ),
      true,
    );
    assert.equal(
      mediaTagExpressionMatches(
        all(taxon("SURGEONFISH"), scene("CLOSE_UP")),
        tags,
      ),
      false,
    );
    assert.equal(
      mediaTagExpressionMatches(all(taxon("SURGEONFISH"), scene("SHOP")), tags),
      true,
    );
    assert.equal(
      mediaTagExpressionMatches(any(scene("CLOSE_UP")), tags),
      false,
    );
    // a genus and its own species asked together under all: the species meets both (the genus term finds the species too)
    assert.equal(
      mediaTagExpressionMatches(
        all(taxon("ZEBRASOMA"), taxon("ZEBRASOMA_XANTHURUM")),
        [taxon("ZEBRASOMA_XANTHURUM")],
      ),
      true,
    );
  });
});
