import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MEDIA_EQUIPMENT_V1,
  MEDIA_PERSON_V1,
  MEDIA_QUALITY_V1,
  MEDIA_SCENES_V1,
  MEDIA_TAXA,
  MEDIA_TAXA_V1,
  MEDIA_TAXA_V2,
  isMediaTagKey,
  mediaTagVocabulary,
  mediaTaxonAncestors,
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
      // version 1's four species, then version 2's (the shop's own)
      "ACROPORA_ABROLHOSENSIS",
      "ACROPORA_AUSTERA",
      "ACROPORA_DIGITIFERA",
      "ACROPORA_DIVARICATA",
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

/*
  THE TAXON LIST, VERSION 2 (task mediatar-fajlista-v2): the shop's species, genera and groups after version 1's keys. WHAT TURNS THIS RED: a version 1 key
  changed or moved (a tag already written would change meaning); a key twice, an unknown parent, a circle, or a level out of order (a species under a
  group, a genus under a species); a key or a name the AI service refuses (UPPER_SNAKE of at most 64 characters, a name of at most 120, at most 400
  taxa in all: acropora-ai-agent apps/api/src/media-tags.ts); a species whose key is not its genus's key and its epithet; a search for a group that
  does not find the species under it; the tagger being told the old list.
*/
describe("the taxon list, version 2", () => {
  const V1_COUNT = MEDIA_TAXA_V1.length;
  const byKey = new Map(MEDIA_TAXA_V2.map((t) => [t.key, t]));

  it("version 1 stands in front, key for key, and the list in use is version 2", () => {
    assert.deepEqual(MEDIA_TAXA_V2.slice(0, V1_COUNT), [...MEDIA_TAXA_V1]);
    assert.equal(MEDIA_TAXA, MEDIA_TAXA_V2);
    assert.ok(MEDIA_TAXA_V2.length > V1_COUNT + 200);
  });

  it("version 1's 29 keys, levels and parents are frozen as written: a tag already recorded keeps its meaning (a change is version 3, not an edit here)", () => {
    const FROZEN =
      "CORAL:GROUP:-,STONY_CORAL:GROUP:CORAL,SPS:GROUP:STONY_CORAL,LPS:GROUP:STONY_CORAL,ACROPORA:GENUS:SPS,MONTIPORA:GENUS:SPS,POCILLOPORA:GENUS:SPS,STYLOPHORA:GENUS:SPS,SERIATOPORA:GENUS:SPS,PORITES:GENUS:SPS,EUPHYLLIA:GENUS:LPS,ACROPORA_MILLEPORA:SPECIES:ACROPORA,ACROPORA_MURICATA:SPECIES:ACROPORA,ACROPORA_DIGITIFERA:SPECIES:ACROPORA,ACROPORA_TENUIS:SPECIES:ACROPORA,POCILLOPORA_DAMICORNIS:SPECIES:POCILLOPORA,STYLOPHORA_PISTILLATA:SPECIES:STYLOPHORA,MONTIPORA_DIGITATA:SPECIES:MONTIPORA,MONTIPORA_CAPITATA:SPECIES:MONTIPORA,SERIATOPORA_HYSTRIX:SPECIES:SERIATOPORA,SOFT_CORAL:GROUP:CORAL,ZOANTHID:GROUP:CORAL,ANEMONE:GROUP:-,FISH:GROUP:-,CLOWNFISH:GROUP:FISH,SURGEONFISH:GROUP:FISH,GOBY:GROUP:FISH,INVERTEBRATE:GROUP:-,ALGA:GROUP:-";
    assert.equal(
      MEDIA_TAXA_V2.slice(0, 29)
        .map((t) => `${t.key}:${t.level}:${t.parentKey ?? "-"}`)
        .join(","),
      FROZEN,
    );
  });

  it("the keys are once, UPPER_SNAKE, and the parents are on the list with the levels in order: species under a genus, genus under a group, groups under groups", () => {
    assert.equal(byKey.size, MEDIA_TAXA_V2.length);
    for (const taxon of MEDIA_TAXA_V2) {
      assert.match(taxon.key, KEY);
      if (taxon.parentKey === null) continue;
      const parent = byKey.get(taxon.parentKey);
      assert.ok(
        parent,
        `${taxon.key}: parent ${taxon.parentKey} not on the list`,
      );
      const allowed: Record<string, string[]> = {
        SPECIES: ["GENUS"],
        GENUS: ["GROUP"],
        GROUP: ["GROUP"],
      };
      assert.ok(
        allowed[taxon.level]!.includes(parent.level),
        `${taxon.key} (${taxon.level}) under ${parent.key} (${parent.level})`,
      );
      // no circle
      let at = taxon;
      for (let steps = 0; at.parentKey !== null; steps++) {
        assert.ok(steps < 6, `${taxon.key}: a circle or a very long chain`);
        at = byKey.get(at.parentKey)!;
      }
    }
  });

  it("what the AI service accepts: at most 400 taxa, a name of at most 120 characters as the model is told it, and a species key that is its genus key plus the epithet", () => {
    assert.ok(MEDIA_TAXA_V2.length <= 400, `${MEDIA_TAXA_V2.length} taxa`);
    for (const t of MEDIA_TAXA_V2) {
      // the name is built as taggerVocabulary() builds it
      const name =
        t.labelLatin && t.labelLatin !== t.labelEn
          ? `${t.labelEn} (${t.labelLatin})`
          : t.labelEn;
      assert.ok(
        name.length > 0 && name.length <= 120,
        `${t.key}: name ${name.length}`,
      );
      assert.ok(!/\p{Cc}/u.test(name), `${t.key}: a control character`);
    }
    for (const t of MEDIA_TAXA_V2.filter((x) => x.level === "SPECIES")) {
      const genus = byKey.get(t.parentKey!)!;
      const [g, ...epithet] = (t.labelLatin ?? "").split(" ");
      assert.equal(g?.toUpperCase(), genus.labelLatin?.toUpperCase(), t.key);
      assert.ok(
        t.key.startsWith(`${genus.key}_`),
        `${t.key}: not ${genus.key}_...`,
      );
      assert.ok(
        epithet.length >= 1,
        `${t.key}: a species has a Latin binomial`,
      );
    }
  });

  it("the valid names stand where the shop's title had a typo or an outdated name, and the typos are not on the list (barracuda's fact-check, 2026-12-07)", () => {
    for (const key of [
      "ANAMPSES_CAERULEOPUNCTATUS",
      "CALCINUS_LAEVIMANUS",
      "ACROPORA_AUSTERA",
      "TUBASTRAEA_FAULKNERI",
      "MITHRACULUS_SCULPTUS",
      "HYMENOCERA_PICTA",
      "MICROMUSSA_LORDHOWENSIS",
    ])
      assert.ok(byKey.has(key), key);
    for (const key of [
      "ANAMPSES_CAERULEOPUNCATUS",
      "CALCINUS_LEAVIMANUS",
      "ACROPORA_AUSTEA",
      "TUBASTREA",
      "MITHRAX_SCULPTUS",
      "HYMENOCERA_ELEGANS",
      "ACANTHASTREA_LORDHOWENSIS",
    ])
      assert.ok(!byKey.has(key), key);
  });

  it("a search for a group finds the species under it, through the genus; the new groups hang where the shop looks them up", () => {
    const surgeon = mediaTaxonWithDescendants("SURGEONFISH");
    assert.ok(
      surgeon.includes("ACANTHURUS") && surgeon.includes("ACANTHURUS_SOHAL"),
    );
    assert.ok(surgeon.includes("ZEBRASOMA_FLAVESCENS"));
    const fish = mediaTaxonWithDescendants("FISH");
    for (const key of [
      "AMPHIPRION_OCELLARIS",
      "GOBIODON_CITRINUS",
      "CENTROPYGE_LORICULA",
      "WRASSE",
      "PTERAPOGON_KAUDERNI",
    ])
      assert.ok(fish.includes(key), key);
    assert.ok(!fish.includes("LYSMATA_AMBOINENSIS"));
    assert.ok(
      mediaTaxonWithDescendants("INVERTEBRATE").includes("LYSMATA_AMBOINENSIS"),
    );
    assert.ok(mediaTaxonWithDescendants("CORAL").includes("FUNGIA"));
    // a genus with one species of the old list keeps its place
    assert.equal(byKey.get("ACROPORA_TENUIS")!.parentKey, "ACROPORA");
  });

  it("the ancestors of a taxon: its genus and the groups up to the root, never itself; nothing for a root or a key not on the list", () => {
    assert.deepEqual(mediaTaxonAncestors("ACROPORA_AUSTERA"), [
      "ACROPORA",
      "SPS",
      "STONY_CORAL",
      "CORAL",
    ]);
    assert.deepEqual(mediaTaxonAncestors("SURGEONFISH"), ["FISH"]);
    assert.deepEqual(mediaTaxonAncestors("FISH"), []);
    assert.deepEqual(mediaTaxonAncestors("NOT_ON_THE_LIST"), []);
    // every taxon's ancestors are exactly the ones whose descendants include it
    for (const t of MEDIA_TAXA_V2)
      for (const a of mediaTaxonAncestors(t.key))
        assert.ok(
          mediaTaxonWithDescendants(a).includes(t.key),
          `${a} > ${t.key}`,
        );
  });

  it("the screen's vocabulary and the tagger's are the same list: version 2, with the shop's species", () => {
    const vocabulary = mediaTagVocabulary();
    assert.equal(vocabulary.version, "media-vocabulary/v2");
    assert.equal(vocabulary.taxon.entries.length, MEDIA_TAXA_V2.length);
    assert.ok(isMediaTagKey("TAXON", "CENTROPYGE_LORICULA"));
    // every version 1 key is still valid: the tags already written stay
    for (const t of MEDIA_TAXA_V1)
      assert.ok(isMediaTagKey("TAXON", t.key), t.key);
  });
});
