import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { TaggerTag } from "./media-tagger.js";
import { withoutParentTaxa, withoutUnsureSpecies } from "./taxon-chain.js";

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
  A SPECIES IS WRITTEN ONLY ON HIGH (card ce7a1796). What turns this red: a MEDIUM, LOW or missing-confidence species passing; a HIGH species lost; a
  genus, a group or a tag of another kind held back by its own confidence (only the SPECIES level is held back); the order of the rest changed; the
  held-back species taking its genus with it (the genus is beside nothing once the species is out, so #3336's guard must keep it).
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

describe("withoutUnsureSpecies", () => {
  it("the measured case: the HIGH species stays, the MEDIUM and LOW ones and one without a confidence are held back", () => {
    assert.deepEqual(
      keys(
        withoutUnsureSpecies([
          species("ZEBRASOMA_XANTHURUM", "HIGH"),
          species("ZEBRASOMA_DESJARDINII", "MEDIUM"),
          species("CENTROPYGE_LORICULA", "LOW"),
          species("ACROPORA_AUSTERA", null),
        ]),
      ),
      ["TAXON:ZEBRASOMA_XANTHURUM"],
    );
  });

  it("known good: a genus and a group of any confidence, and the other kinds of tag, stay in the answer's order", () => {
    const answered = [
      upper("ZEBRASOMA", "GENUS", "LOW"),
      species("ZEBRASOMA_XANTHURUM", "HIGH"),
      upper("ANTHIAS", "GROUP", "MEDIUM"),
      { ...scene, confidence: "LOW" as const },
    ];
    assert.deepEqual(withoutUnsureSpecies(answered), answered);
  });

  it("an empty answer is returned as it is", () => {
    assert.deepEqual(withoutUnsureSpecies([]), []);
  });

  it("a SCENE tag whose level looks like a species is not a taxon and is never held back", () => {
    const odd: TaggerTag = {
      kind: "SCENE",
      key: "CLOSE_UP",
      level: "SPECIES",
      confidence: "LOW",
    };
    assert.deepEqual(withoutUnsureSpecies([odd]), [odd]);
  });

  it("with withoutParentTaxa after it, an unsure species leaves its genus on the picture; a sure species still takes the genus out (#3336)", () => {
    const run = (tags: TaggerTag[]) =>
      keys(withoutParentTaxa(withoutUnsureSpecies(tags)));
    assert.deepEqual(
      run([
        upper("ZEBRASOMA", "GENUS", "MEDIUM"),
        species("ZEBRASOMA_XANTHURUM", "MEDIUM"),
      ]),
      ["TAXON:ZEBRASOMA"],
    );
    assert.deepEqual(
      run([
        upper("ZEBRASOMA", "GENUS", "MEDIUM"),
        species("ZEBRASOMA_XANTHURUM", "HIGH"),
      ]),
      ["TAXON:ZEBRASOMA_XANTHURUM"],
    );
  });
});
