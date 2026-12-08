import { MEDIA_TAXA, mediaTaxonAncestors } from "@acropora/types";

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
 * A SPECIES IS WRITTEN ONLY WHEN THE MODEL IS SURE (card ce7a1796, acrobot's decision 2026-12-09; barracuda's review of #3346). A species-level
 * taxon whose confidence is not HIGH (MEDIUM, LOW, or none) is not written as a species: it stays a suggestion (the run item still carries it
 * with its confidence), and the picture gets its GENUS instead, with the species' own confidence. The genus is there because the real answer
 * has no genus beside a species: the instruction says "never both a key and its parent" and the AI service's guard (`PARENT_OF_GIVEN`) takes the
 * genus out of an answer that gives the species. Dropping the species alone would leave the picture without any taxon, though the genus was
 * at least as sure as the species. The genus is not doubled: one the answer already holds, or one an earlier unsure species of the same genus
 * gave, is not added again. A species with no known genus is dropped. The genus sits where the species was; the HIGH species, a genus, a
 * group and the other kinds of tag are returned as they are, in their order. Measured on 25 pictures x 3 runs (stage, v1 instruction): with the
 * species only on HIGH 13 species were applied and none wrong, while the 5 wrong species of the same runs were all below HIGH. Run it BEFORE
 * `withoutParentTaxa`: a sure species of the same genus still takes the genus out afterwards (#3336).
 */
export function unsureSpeciesAsGenus(
  answered: readonly TaggerTag[],
): TaggerTag[] {
  const written = new Set(
    answered
      .filter(
        (tag) =>
          tag.kind === "TAXON" &&
          !(tag.level === "SPECIES" && tag.confidence !== "HIGH"),
      )
      .map((tag) => tag.key),
  );
  const out: TaggerTag[] = [];
  for (const tag of answered) {
    if (
      tag.kind !== "TAXON" ||
      tag.level !== "SPECIES" ||
      tag.confidence === "HIGH"
    ) {
      out.push(tag);
      continue;
    }
    const genus = mediaTaxonAncestors(tag.key)[0];
    if (genus === undefined || written.has(genus)) continue;
    written.add(genus);
    out.push({
      kind: "TAXON",
      key: genus,
      level: MEDIA_TAXA.find((t) => t.key === genus)?.level ?? null,
      confidence: tag.confidence,
    });
  }
  return out;
}
