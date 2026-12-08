import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { TaggerTag } from "./media-tagger.js";
import { withoutParentTaxa, unsureSpeciesAsGenus } from "./taxon-chain.js";

/*
  NO TAXON BESIDE ONE UNDER IT (card f29e1f81). What turns this red: the measured cases coming back (FISH beside CENTROPYGE_LORICULA, the genus
  ZEBRASOMA beside ZEBRASOMA_XANTHURUM); an unrelated taxon, a sibling, or a tag of another kind lost with them; the order of the rest changed;
  a person's taxon not counted; a taxon above ITSELF (the same key twice) dropping both.
*/
const taxon = (
  key: string,
  confidence: TaggerTag["confidence"] = "HIGH",
): TaggerTag => ({ kind: "TAXON", key, level: "SPECIES", confidence });
const scene: TaggerTag = {
  kind: "SCENE",
  key: "CLOSE_UP",
  level: null,
  confidence: "HIGH",
};
const keys = (tags: TaggerTag[]) => tags.map((t) => `${t.kind}:${t.key}`);

describe("withoutParentTaxa: the two measured cases", () => {
  it("a group beside its species (FISH beside CENTROPYGE_LORICULA, three levels up through the genus and ANGELFISH) is left out", () => {
    assert.deepEqual(
      keys(
        withoutParentTaxa([taxon("FISH"), taxon("CENTROPYGE_LORICULA"), scene]),
      ),
      ["TAXON:CENTROPYGE_LORICULA", "SCENE:CLOSE_UP"],
    );
  });

  it("a genus beside its species (ZEBRASOMA beside ZEBRASOMA_XANTHURUM) is left out, in either order", () => {
    for (const answered of [
      [taxon("ZEBRASOMA"), taxon("ZEBRASOMA_XANTHURUM")],
      [taxon("ZEBRASOMA_XANTHURUM"), taxon("ZEBRASOMA")],
    ])
      assert.deepEqual(keys(withoutParentTaxa(answered)), [
        "TAXON:ZEBRASOMA_XANTHURUM",
      ]);
  });

  it("the whole chain at once keeps only the deepest: the group, the genus and the species said together leave the species", () => {
    assert.deepEqual(
      keys(
        withoutParentTaxa([
          taxon("FISH"),
          taxon("SURGEONFISH"),
          taxon("ZEBRASOMA"),
          taxon("ZEBRASOMA_XANTHURUM"),
        ]),
      ),
      ["TAXON:ZEBRASOMA_XANTHURUM"],
    );
  });
});

describe("withoutParentTaxa: what stays", () => {
  it("known good: a species with an unrelated taxon, a sibling species and another kind of tag all stay, in the answer's order", () => {
    const answered = [
      taxon("ZEBRASOMA_XANTHURUM"),
      taxon("ANTHIAS"),
      taxon("ZEBRASOMA_DESJARDINII"),
      scene,
    ];
    assert.deepEqual(keys(withoutParentTaxa(answered)), keys(answered));
    // the same list, the same objects: nothing is rewritten
    assert.deepEqual(withoutParentTaxa(answered), answered);
  });

  it("a taxon on its own, an empty answer, an unknown key and the same key twice are returned as they are", () => {
    assert.deepEqual(keys(withoutParentTaxa([taxon("FISH")])), ["TAXON:FISH"]);
    assert.deepEqual(withoutParentTaxa([]), []);
    assert.deepEqual(
      keys(withoutParentTaxa([taxon("NO_SUCH_KEY"), taxon("FISH")])),
      ["TAXON:NO_SUCH_KEY", "TAXON:FISH"],
    );
    assert.deepEqual(keys(withoutParentTaxa([taxon("FISH"), taxon("FISH")])), [
      "TAXON:FISH",
      "TAXON:FISH",
    ]);
  });

  it("a SCENE or QUALITY tag whose key looks like a taxon's is not a taxon and is never dropped", () => {
    const odd: TaggerTag = {
      kind: "SCENE",
      key: "FISH",
      level: null,
      confidence: "LOW",
    };
    assert.deepEqual(
      keys(withoutParentTaxa([odd, taxon("CENTROPYGE_LORICULA")])),
      ["SCENE:FISH", "TAXON:CENTROPYGE_LORICULA"],
    );
  });
});

describe("withoutParentTaxa: the taxa a person put on the picture", () => {
  it("an answered group or genus above a person's species is left out; the person's own taxon is not in the answer and is never touched", () => {
    assert.deepEqual(
      keys(
        withoutParentTaxa(
          [taxon("FISH"), taxon("ZEBRASOMA"), scene],
          ["CENTROPYGE_LORICULA"],
        ),
      ),
      ["TAXON:ZEBRASOMA", "SCENE:CLOSE_UP"],
    );
  });

  it("a person's group does NOT remove the AI's species under it: the person's tag stays, and so does the AI's more exact one", () => {
    assert.deepEqual(
      keys(withoutParentTaxa([taxon("ZEBRASOMA_XANTHURUM")], ["FISH"])),
      ["TAXON:ZEBRASOMA_XANTHURUM"],
    );
  });

  it("the person's taxon and the AI's say the same key: the AI's is kept (its own row), nothing is above itself", () => {
    assert.deepEqual(keys(withoutParentTaxa([taxon("FISH")], ["FISH"])), [
      "TAXON:FISH",
    ]);
  });
});

/*
  A SPECIES IS WRITTEN ONLY ON HIGH, AND AN UNSURE ONE GIVES ITS GENUS (card ce7a1796, barracuda's review of #3346). The real answer has no genus beside
  a species (the instruction and the AI service's PARENT_OF_GIVEN guard), so a species alone, below HIGH, must become its genus or the picture is left
  without a taxon. What turns this red: a MEDIUM, LOW or missing-confidence species passing; a HIGH species lost or changed; an unsure species
  dropped without its genus; the genus given the wrong level or confidence; the genus doubled (one the answer holds, or two species of one genus);
  a genus, a group or a tag of another kind changed; the order of the rest changed; the genus beside a sure species surviving withoutParentTaxa.
*/
const species = (
  key: string,
  confidence: TaggerTag["confidence"],
): TaggerTag => ({
  kind: "TAXON",
  key,
  level: "SPECIES",
  confidence,
});
const upper = (
  key: string,
  level: "GENUS" | "GROUP",
  confidence: TaggerTag["confidence"],
): TaggerTag => ({ kind: "TAXON", key, level, confidence });

describe("unsureSpeciesAsGenus", () => {
  it("the real answer shape: a lone unsure species (no genus beside it) becomes its genus, with the species' confidence and the GENUS level", () => {
    assert.deepEqual(
      unsureSpeciesAsGenus([species("ZEBRASOMA_DESJARDINII", "MEDIUM")]),
      [upper("ZEBRASOMA", "GENUS", "MEDIUM")],
    );
    assert.deepEqual(
      unsureSpeciesAsGenus([species("CENTROPYGE_LORICULA", "LOW")]),
      [upper("CENTROPYGE", "GENUS", "LOW")],
    );
    assert.deepEqual(
      unsureSpeciesAsGenus([species("ACROPORA_AUSTERA", null)]),
      [upper("ACROPORA", "GENUS", null)],
    );
  });

  it("a HIGH species is written as it is", () => {
    const answered = [species("ZEBRASOMA_DESJARDINII", "HIGH")];
    assert.deepEqual(unsureSpeciesAsGenus(answered), answered);
  });

  it("the genus sits where the species was, and the rest keeps its order", () => {
    assert.deepEqual(
      keys(
        unsureSpeciesAsGenus([
          upper("ANTHIAS", "GROUP", "LOW"),
          species("ZEBRASOMA_DESJARDINII", "MEDIUM"),
          scene,
          species("CENTROPYGE_LORICULA", "HIGH"),
        ]),
      ),
      [
        "TAXON:ANTHIAS",
        "TAXON:ZEBRASOMA",
        "SCENE:CLOSE_UP",
        "TAXON:CENTROPYGE_LORICULA",
      ],
    );
  });

  it("the genus is not doubled: one the answer already holds stays as the answer said it, and two unsure species of one genus give it once", () => {
    assert.deepEqual(
      unsureSpeciesAsGenus([
        upper("ZEBRASOMA", "GENUS", "HIGH"),
        species("ZEBRASOMA_DESJARDINII", "MEDIUM"),
      ]),
      [upper("ZEBRASOMA", "GENUS", "HIGH")],
    );
    assert.deepEqual(
      unsureSpeciesAsGenus([
        species("ZEBRASOMA_DESJARDINII", "MEDIUM"),
        species("ZEBRASOMA_XANTHURUM", "LOW"),
      ]),
      [upper("ZEBRASOMA", "GENUS", "MEDIUM")],
    );
  });

  it("known good: a genus and a group of any confidence, and the other kinds of tag, are returned as they are; an empty answer too", () => {
    const answered = [
      upper("ZEBRASOMA", "GENUS", "LOW"),
      upper("ANTHIAS", "GROUP", "MEDIUM"),
      { ...scene, confidence: "LOW" as const },
    ];
    assert.deepEqual(unsureSpeciesAsGenus(answered), answered);
    assert.deepEqual(unsureSpeciesAsGenus([]), []);
  });

  it("a species with no known genus (a key not on the list) is dropped; a SCENE tag with a species level is not a taxon and stays", () => {
    assert.deepEqual(unsureSpeciesAsGenus([species("NO_SUCH_KEY", "LOW")]), []);
    const odd: TaggerTag = {
      kind: "SCENE",
      key: "CLOSE_UP",
      level: "SPECIES",
      confidence: "LOW",
    };
    assert.deepEqual(unsureSpeciesAsGenus([odd]), [odd]);
  });

  it("with withoutParentTaxa after it: an unsure species leaves its genus on the picture; a sure species still takes the genus out (#3336)", () => {
    const run = (tags: TaggerTag[]) =>
      keys(withoutParentTaxa(unsureSpeciesAsGenus(tags)));
    assert.deepEqual(run([species("ZEBRASOMA_DESJARDINII", "MEDIUM")]), [
      "TAXON:ZEBRASOMA",
    ]);
    assert.deepEqual(
      run([
        species("ZEBRASOMA_DESJARDINII", "MEDIUM"),
        species("ZEBRASOMA_XANTHURUM", "HIGH"),
      ]),
      ["TAXON:ZEBRASOMA_XANTHURUM"],
    );
  });
});
