import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MEDIA_EQUIPMENT_V1,
  MEDIA_PERSON_V1,
  MEDIA_QUALITY_V1,
  MEDIA_SCENES_V1,
  MEDIA_TAXA_V1,
  isMediaTagKey,
  mediaTagVocabulary,
  mediaTaxonWithDescendants,
} from "../index.js";

/**
 * THE MÉDIATÁR'S TAG LISTS (mediatar-ai-cimkezes). WHAT TURNS IT RED: a taxon whose parent is not on the list or whose chain runs in a
 * circle (the AI service refuses such a list, and the search walks it); a key twice in a kind; a key that is not UPPER_SNAKE (the AI
 * service refuses it); the research vocabulary's (K4) keys changed; a search for a genus that misses its species; the model's English
 * leaking into the screen's vocabulary.
 */
const KEY = /^[A-Z][A-Z0-9_]{0,63}$/;

describe("the media tag lists", () => {
  it("every key is UPPER_SNAKE and once in its kind; every parent is on the list and no chain runs in a circle", () => {
    for (const list of [
      MEDIA_TAXA_V1,
      MEDIA_EQUIPMENT_V1,
      MEDIA_SCENES_V1,
      MEDIA_QUALITY_V1,
      MEDIA_PERSON_V1,
    ]) {
      const keys = list.map((e) => e.key);
      assert.equal(new Set(keys).size, keys.length);
      for (const key of keys) assert.match(key, KEY);
    }
    const byKey = new Map(MEDIA_TAXA_V1.map((t) => [t.key, t]));
    for (const taxon of MEDIA_TAXA_V1) {
      let at = taxon;
      for (let steps = 0; at.parentKey !== null; steps++) {
        assert.ok(steps < MEDIA_TAXA_V1.length, `${taxon.key}: a circle`);
        const parent = byKey.get(at.parentKey);
        assert.ok(
          parent,
          `${taxon.key}: parent ${at.parentKey} not on the list`,
        );
        at = parent;
      }
    }
  });

  it("the research vocabulary's (K4 v1) taxon keys stand unchanged, with their levels and parents", () => {
    const k4 = [
      ["CORAL", "GROUP", null],
      ["STONY_CORAL", "GROUP", "CORAL"],
      ["SPS", "GROUP", "STONY_CORAL"],
      ["LPS", "GROUP", "STONY_CORAL"],
      ["ACROPORA", "GENUS", "SPS"],
      ["MONTIPORA", "GENUS", "SPS"],
      ["POCILLOPORA", "GENUS", "SPS"],
      ["STYLOPHORA", "GENUS", "SPS"],
      ["SERIATOPORA", "GENUS", "SPS"],
      ["PORITES", "GENUS", "SPS"],
      ["EUPHYLLIA", "GENUS", "LPS"],
      ["ACROPORA_MILLEPORA", "SPECIES", "ACROPORA"],
      ["ACROPORA_MURICATA", "SPECIES", "ACROPORA"],
      ["ACROPORA_DIGITIFERA", "SPECIES", "ACROPORA"],
      ["ACROPORA_TENUIS", "SPECIES", "ACROPORA"],
      ["POCILLOPORA_DAMICORNIS", "SPECIES", "POCILLOPORA"],
      ["STYLOPHORA_PISTILLATA", "SPECIES", "STYLOPHORA"],
      ["MONTIPORA_DIGITATA", "SPECIES", "MONTIPORA"],
      ["MONTIPORA_CAPITATA", "SPECIES", "MONTIPORA"],
      ["SERIATOPORA_HYSTRIX", "SPECIES", "SERIATOPORA"],
    ];
    assert.deepEqual(
      MEDIA_TAXA_V1.slice(0, k4.length).map((t) => [
        t.key,
        t.level,
        t.parentKey,
      ]),
      k4,
    );
  });

  it("a taxon search finds the taxon and everything under it, and nothing for a key not on the list", () => {
    assert.deepEqual(mediaTaxonWithDescendants("ACROPORA").sort(), [
      "ACROPORA",
      "ACROPORA_DIGITIFERA",
      "ACROPORA_MILLEPORA",
      "ACROPORA_MURICATA",
      "ACROPORA_TENUIS",
    ]);
    assert.deepEqual(mediaTaxonWithDescendants("ACROPORA_TENUIS"), [
      "ACROPORA_TENUIS",
    ]);
    assert.ok(
      mediaTaxonWithDescendants("CORAL").includes("SERIATOPORA_HYSTRIX"),
    );
    assert.ok(!mediaTaxonWithDescendants("CORAL").includes("CLOWNFISH"));
    assert.deepEqual(mediaTaxonWithDescendants("NINCS_ILYEN"), []);
  });

  it("isMediaTagKey: only the kind's own list", () => {
    assert.equal(isMediaTagKey("TAXON", "ACROPORA"), true);
    assert.equal(isMediaTagKey("EQUIPMENT", "ACROPORA"), false);
    assert.equal(isMediaTagKey("PERSON", "RECOGNIZABLE_FACE"), true);
    assert.equal(isMediaTagKey("TAXON", "acropora"), false);
  });

  it("the screen's vocabulary: Hungarian labels, the selection per kind, the axis on quality, no English", () => {
    const vocabulary = mediaTagVocabulary();
    assert.deepEqual(
      [
        vocabulary.taxon.selection,
        vocabulary.equipment.selection,
        vocabulary.scene.selection,
        vocabulary.quality.selection,
        vocabulary.person.selection,
      ],
      ["multi", "multi", "single", "single", "single"],
    );
    assert.deepEqual(
      vocabulary.taxon.entries.find((e) => e.key === "ACROPORA_MILLEPORA"),
      {
        key: "ACROPORA_MILLEPORA",
        labelHu: "Acropora millepora",
        labelLatin: "Acropora millepora",
        parentKey: "ACROPORA",
        level: "SPECIES",
      },
    );
    assert.ok(vocabulary.quality.entries.every((e) => e.axis));
    assert.deepEqual(
      vocabulary.person.entries.map((e) => e.key),
      ["NONE", "PRESENT", "RECOGNIZABLE_FACE"],
    );
    assert.ok(!JSON.stringify(vocabulary).includes("labelEn"));
  });
});
