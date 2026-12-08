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
