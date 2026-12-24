/**
 * OCEAMO'S ORGANIC ANALYSIS (card d9f9761f): its targeted substance groups, as a closed list, in the report's order. A group the
 * list does not have stops the reading.
 */
export const ICP_ORGANIC_GROUPS = [
  "PESTICIDES",
  "HERBICIDES",
  "ANTIBIOTICS",
  "PHARMACEUTICALS",
  "MARINE_TOXINS",
  "BIOGENIC_AMINES",
  "VITAMINS",
  "AMINO_ACIDS",
  "PLASTICISERS",
  "ENVIRONMENTAL",
  "PRESERVATIVES",
  "PFAS",
  "OTHER",
] as const;
export type IcpOrganicGroup = (typeof ICP_ORGANIC_GROUPS)[number];
