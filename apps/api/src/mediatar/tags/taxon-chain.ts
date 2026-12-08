import { mediaTaxonAncestors } from "@acropora/types";

import type { TaggerTag } from "./media-tagger.js";

/**
 * NO TAXON BESIDE ONE UNDER IT (card f29e1f81). The answered tags without a taxon that sits ABOVE another taxon of the picture: a group, or a
 * genus, beside its own species or genus says the same animal twice (FISH beside CENTROPYGE_LORICULA, the genus ZEBRASOMA beside
 * ZEBRASOMA_XANTHURUM), and the search finds the upper one through the chain anyway. The AI service's guard already drops it WITHIN one answer
 * (`PARENT_OF_GIVEN`), but that is the service's check: the OS does not take it on trust, and the guard cannot see what a PERSON put on the
 * picture. So the OS applies the same rule to what it writes: `keptElsewhere` are the picture's taxa the answer does not replace (a person's),
 * and an answered taxon above any of them, or above another answered one, is left out. Tags of another kind, and taxa that are not above
 * anything, are returned as they are, in their order. A taxon is above another when it is on the other's chain up to the root
 * (`mediaTaxonAncestors`), through any number of levels, so a missing middle level does not hide the relation.
 */
export function withoutParentTaxa(
  answered: readonly TaggerTag[],
  keptElsewhere: readonly string[] = [],
): TaggerTag[] {
  const taxa = [
    ...answered.filter((tag) => tag.kind === "TAXON").map((tag) => tag.key),
    ...keptElsewhere,
  ];
  const above = new Set(taxa.flatMap((key) => mediaTaxonAncestors(key)));
  return answered.filter((tag) => tag.kind !== "TAXON" || !above.has(tag.key));
}

/**
 * A SPECIES IS WRITTEN ONLY WHEN THE MODEL IS SURE (card ce7a1796, acrobot's decision 2026-12-09). The answered tags without a species-level
 * taxon whose confidence is not HIGH: the model's MEDIUM and LOW species stay a suggestion (the run item still carries them with their
 * confidence), not a tag. Measured on 25 pictures x 3 runs (stage, v1 instruction): with this rule 13 species were applied and none of them
 * wrong, while the 5 wrong species of the same runs were all below HIGH. A missing confidence counts as not sure. Only the SPECIES level is
 * held back: a genus, a group and the other kinds of tag are returned as they are, in their order, so a held-back species leaves its genus
 * (if the answer said it) on the picture. Run it BEFORE `withoutParentTaxa`: a genus beside a species that is not written is not beside it.
 */
export function withoutUnsureSpecies(
  answered: readonly TaggerTag[],
): TaggerTag[] {
  return answered.filter(
    (tag) =>
      tag.kind !== "TAXON" ||
      tag.level !== "SPECIES" ||
      tag.confidence === "HIGH",
  );
}
