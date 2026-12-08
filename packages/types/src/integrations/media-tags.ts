/**
 * THE MEDIATÁR'S TAGS (task mediatar-ai-cimkezes, plan exchange/tartalom/mediatar-ai-cimkezes-terv-2026-12-07.md).
 *
 * A picture of the library gets tags from CLOSED lists only: a taxon, an equipment kind, a scene, the quality axes and a person mark.
 * The AI service (`POST /v1/media-tags`) may only answer with keys from these lists; a person may add a tag from them, or reject an AI
 * tag. Nothing here is free text, so no tag carries a name or a sentence. The lists are the OS's own and versioned: the taxon list
 * takes the research vocabulary's (K4) keys unchanged, so the two can be merged later, and adds the groups a shop's pictures need
 * (fish, soft coral, anemone, invertebrate, alga). Which further species join is a person's decision, not the model's.
 */

import { MEDIA_TAXA_V2_ADDITIONS } from "./media-taxa-v2.js";

export const MEDIA_TAG_KINDS = [
  "TAXON",
  "EQUIPMENT",
  "SCENE",
  "QUALITY",
  "PERSON",
] as const;
export type MediaTagKind = (typeof MEDIA_TAG_KINDS)[number];

export const MEDIA_TAG_SOURCES = ["AI", "HUMAN"] as const;
export type MediaTagSource = (typeof MEDIA_TAG_SOURCES)[number];

export const MEDIA_TAG_CONFIDENCES = ["LOW", "MEDIUM", "HIGH"] as const;
export type MediaTagConfidence = (typeof MEDIA_TAG_CONFIDENCES)[number];

export const MEDIA_TAXON_LEVELS = ["SPECIES", "GENUS", "GROUP"] as const;
export type MediaTaxonLevel = (typeof MEDIA_TAXON_LEVELS)[number];

export const MEDIA_TAG_VOCABULARY_VERSION = "media-vocabulary/v2";

export interface MediaTaxonEntry {
  key: string;
  parentKey: string | null;
  level: MediaTaxonLevel;
  labelHu: string;
  labelLatin: string | null;
  /** What the tagging model is told the key means (it reads English best). */
  labelEn: string;
}

export interface MediaTagEntry {
  key: string;
  labelHu: string;
  labelEn: string;
}

export interface MediaQualityEntry extends MediaTagEntry {
  axis: "SHARPNESS" | "EXPOSURE" | "COLOR_CAST";
}

const taxon = (
  key: string,
  level: MediaTaxonLevel,
  parentKey: string | null,
  labelHu: string,
  labelLatin: string | null,
  labelEn: string,
): MediaTaxonEntry => ({ key, parentKey, level, labelHu, labelLatin, labelEn });

/** The taxa, version 1. The first block is the K4 research vocabulary's, key for key; the second is the shop's groups. */
export const MEDIA_TAXA_V1: readonly MediaTaxonEntry[] = [
  taxon("CORAL", "GROUP", null, "korall", "Anthozoa", "coral"),
  taxon(
    "STONY_CORAL",
    "GROUP",
    "CORAL",
    "kőkorall",
    "Scleractinia",
    "stony coral",
  ),
  taxon(
    "SPS",
    "GROUP",
    "STONY_CORAL",
    "SPS (kis polipú kőkorall)",
    null,
    "small polyp stony coral (SPS)",
  ),
  taxon(
    "LPS",
    "GROUP",
    "STONY_CORAL",
    "LPS (nagy polipú kőkorall)",
    null,
    "large polyp stony coral (LPS)",
  ),
  taxon("ACROPORA", "GENUS", "SPS", "Acropora", "Acropora", "Acropora"),
  taxon("MONTIPORA", "GENUS", "SPS", "Montipora", "Montipora", "Montipora"),
  taxon(
    "POCILLOPORA",
    "GENUS",
    "SPS",
    "Pocillopora",
    "Pocillopora",
    "Pocillopora",
  ),
  taxon("STYLOPHORA", "GENUS", "SPS", "Stylophora", "Stylophora", "Stylophora"),
  taxon(
    "SERIATOPORA",
    "GENUS",
    "SPS",
    "Seriatopora",
    "Seriatopora",
    "Seriatopora",
  ),
  taxon("PORITES", "GENUS", "SPS", "Porites", "Porites", "Porites"),
  taxon("EUPHYLLIA", "GENUS", "LPS", "Euphyllia", "Euphyllia", "Euphyllia"),
  taxon(
    "ACROPORA_MILLEPORA",
    "SPECIES",
    "ACROPORA",
    "Acropora millepora",
    "Acropora millepora",
    "Acropora millepora",
  ),
  taxon(
    "ACROPORA_MURICATA",
    "SPECIES",
    "ACROPORA",
    "Acropora muricata",
    "Acropora muricata",
    "Acropora muricata",
  ),
  taxon(
    "ACROPORA_DIGITIFERA",
    "SPECIES",
    "ACROPORA",
    "Acropora digitifera",
    "Acropora digitifera",
    "Acropora digitifera",
  ),
  taxon(
    "ACROPORA_TENUIS",
    "SPECIES",
    "ACROPORA",
    "Acropora tenuis",
    "Acropora tenuis",
    "Acropora tenuis",
  ),
  taxon(
    "POCILLOPORA_DAMICORNIS",
    "SPECIES",
    "POCILLOPORA",
    "Pocillopora damicornis",
    "Pocillopora damicornis",
    "Pocillopora damicornis",
  ),
  taxon(
    "STYLOPHORA_PISTILLATA",
    "SPECIES",
    "STYLOPHORA",
    "Stylophora pistillata",
    "Stylophora pistillata",
    "Stylophora pistillata",
  ),
  taxon(
    "MONTIPORA_DIGITATA",
    "SPECIES",
    "MONTIPORA",
    "Montipora digitata",
    "Montipora digitata",
    "Montipora digitata",
  ),
  taxon(
    "MONTIPORA_CAPITATA",
    "SPECIES",
    "MONTIPORA",
    "Montipora capitata",
    "Montipora capitata",
    "Montipora capitata",
  ),
  taxon(
    "SERIATOPORA_HYSTRIX",
    "SPECIES",
    "SERIATOPORA",
    "Seriatopora hystrix",
    "Seriatopora hystrix",
    "Seriatopora hystrix",
  ),

  taxon(
    "SOFT_CORAL",
    "GROUP",
    "CORAL",
    "lágykorall",
    "Alcyonacea",
    "soft coral (leather, tree, xenia, mushroom)",
  ),
  taxon(
    "ZOANTHID",
    "GROUP",
    "CORAL",
    "Zoanthus és Palythoa",
    "Zoantharia",
    "zoanthid (Zoanthus, Palythoa)",
  ),
  taxon("ANEMONE", "GROUP", null, "tengerirózsa", "Actiniaria", "sea anemone"),
  taxon("FISH", "GROUP", null, "hal", null, "fish"),
  taxon(
    "CLOWNFISH",
    "GROUP",
    "FISH",
    "bohóchal",
    "Amphiprioninae",
    "clownfish",
  ),
  taxon(
    "SURGEONFISH",
    "GROUP",
    "FISH",
    "doktorhal",
    "Acanthuridae",
    "surgeonfish or tang",
  ),
  taxon("GOBY", "GROUP", "FISH", "gébféle", "Gobiidae", "goby"),
  taxon(
    "INVERTEBRATE",
    "GROUP",
    null,
    "gerinctelen (rák, csiga, tengeri csillag, sün)",
    null,
    "invertebrate other than coral or anemone (shrimp, crab, snail, starfish, urchin)",
  ),
  taxon("ALGA", "GROUP", null, "alga", null, "macroalga or algae"),
];

/**
 * The taxa, version 2: version 1 unchanged and in front (the tags already written stay valid), then the shop's species, genera and groups
 * (`media-taxa-v2.ts`). A key is never changed or removed: a change is a version 3.
 */
export const MEDIA_TAXA_V2: readonly MediaTaxonEntry[] = [
  ...MEDIA_TAXA_V1,
  ...MEDIA_TAXA_V2_ADDITIONS,
];

/** The taxon list in use: the tagger is told it, a person picks from it, a search walks it. */
export const MEDIA_TAXA: readonly MediaTaxonEntry[] = MEDIA_TAXA_V2;

/** The kinds of the aquarium equipment record (`AquariumEquipmentKind`, `aquariums/dto/aquarium.dto.ts`), key for key. */
export const MEDIA_EQUIPMENT_V1: readonly MediaTagEntry[] = [
  { key: "VILAGITAS", labelHu: "világítás", labelEn: "aquarium lighting" },
  {
    key: "ARAMOLTATAS",
    labelHu: "áramoltatás",
    labelEn: "circulation or wave pump",
  },
  { key: "LEHABZO", labelHu: "lehabzó", labelEn: "protein skimmer" },
  { key: "FELNYOMO", labelHu: "felnyomó szivattyú", labelEn: "return pump" },
  {
    key: "BIO_SZURES",
    labelHu: "biológiai szűrés",
    labelEn: "biological filtration (sump, filter media)",
  },
  { key: "MEDIA_REAKTOR", labelHu: "médiareaktor", labelEn: "media reactor" },
  {
    key: "NYOMELEM_ADAGOLO",
    labelHu: "nyomelem-adagoló",
    labelEn: "dosing pump",
  },
  { key: "FUTES", labelHu: "fűtés", labelEn: "heater" },
  { key: "HUTES", labelHu: "hűtés", labelEn: "chiller or cooling fan" },
  {
    key: "EGYEB",
    labelHu: "egyéb eszköz",
    labelEn: "other aquarium equipment",
  },
];

export const MEDIA_SCENES_V1: readonly MediaTagEntry[] = [
  {
    key: "AQUARIUM_OVERVIEW",
    labelHu: "akvárium-összkép",
    labelEn: "a whole aquarium or most of it",
  },
  {
    key: "CLOSE_UP",
    labelHu: "közeli (korall vagy hal)",
    labelEn: "a close-up of a coral, a fish or another animal",
  },
  {
    key: "PRODUCT",
    labelHu: "termékfotó",
    labelEn:
      "a product photo (a packaged item or a single item on a plain background)",
  },
  {
    key: "SHOP",
    labelHu: "üzlet",
    labelEn: "the shop (sales floor, shelves, display tanks)",
  },
  {
    key: "SERVICE_WORK",
    labelHu: "szerviz vagy munka",
    labelEn: "service or installation work",
  },
  { key: "EVENT", labelHu: "rendezvény", labelEn: "an event or a gathering" },
  { key: "OTHER", labelHu: "egyéb", labelEn: "anything else" },
];

export const MEDIA_QUALITY_V1: readonly MediaQualityEntry[] = [
  { key: "SHARP", axis: "SHARPNESS", labelHu: "éles", labelEn: "sharp" },
  {
    key: "BLURRY",
    axis: "SHARPNESS",
    labelHu: "elmosódott",
    labelEn: "blurry",
  },
  {
    key: "EXPOSURE_GOOD",
    axis: "EXPOSURE",
    labelHu: "jó expozíció",
    labelEn: "good exposure",
  },
  { key: "DARK", axis: "EXPOSURE", labelHu: "sötét", labelEn: "dark" },
  {
    key: "BLOWN_OUT",
    axis: "EXPOSURE",
    labelHu: "beégett",
    labelEn: "blown out",
  },
  {
    key: "NO_COLOR_CAST",
    axis: "COLOR_CAST",
    labelHu: "nincs színtorzulás",
    labelEn: "no colour cast",
  },
  {
    key: "COLOR_CAST",
    axis: "COLOR_CAST",
    labelHu: "vízalatti színtorzulás",
    labelEn: "colour cast",
  },
];

/** One value per picture. No face recognition and no identity: the mark says whether a person is visible, nothing about who. */
export const MEDIA_PERSON_V1: readonly MediaTagEntry[] = [
  { key: "NONE", labelHu: "nincs rajta ember", labelEn: "no person" },
  {
    key: "PRESENT",
    labelHu: "van rajta ember",
    labelEn: "a person is visible",
  },
  {
    key: "RECOGNIZABLE_FACE",
    labelHu: "felismerhető arc",
    labelEn: "a recognizable face",
  },
];

/** How many tags of a kind one picture may hold: many taxa and equipment kinds, one scene, one value per quality axis, one person mark. */
export const MEDIA_TAG_SELECTION: Readonly<
  Record<MediaTagKind, "single" | "multi">
> = {
  TAXON: "multi",
  EQUIPMENT: "multi",
  SCENE: "single",
  /** single PER AXIS: each entry names its axis */
  QUALITY: "single",
  PERSON: "single",
};

export interface MediaTagVocabularyEntry {
  key: string;
  labelHu: string;
  labelLatin?: string | null;
  parentKey?: string | null;
  level?: MediaTaxonLevel;
  axis?: MediaQualityEntry["axis"];
}

export interface MediaTagVocabularyKind {
  selection: "single" | "multi";
  entries: MediaTagVocabularyEntry[];
}

/** `GET /mediatar/tag-vocabulary`: Hungarian labels, the model's English left out. */
export interface MediaTagVocabulary {
  version: string;
  taxon: MediaTagVocabularyKind;
  equipment: MediaTagVocabularyKind;
  scene: MediaTagVocabularyKind;
  quality: MediaTagVocabularyKind;
  person: MediaTagVocabularyKind;
}

const plain = (entries: readonly MediaTagEntry[]) =>
  entries.map(({ key, labelHu }) => ({ key, labelHu }));

export function mediaTagVocabulary(): MediaTagVocabulary {
  return {
    version: MEDIA_TAG_VOCABULARY_VERSION,
    taxon: {
      selection: MEDIA_TAG_SELECTION.TAXON,
      entries: MEDIA_TAXA.map(
        ({ key, parentKey, level, labelHu, labelLatin }) => ({
          key,
          labelHu,
          labelLatin,
          parentKey,
          level,
        }),
      ),
    },
    equipment: {
      selection: MEDIA_TAG_SELECTION.EQUIPMENT,
      entries: plain(MEDIA_EQUIPMENT_V1),
    },
    scene: {
      selection: MEDIA_TAG_SELECTION.SCENE,
      entries: plain(MEDIA_SCENES_V1),
    },
    quality: {
      selection: MEDIA_TAG_SELECTION.QUALITY,
      entries: MEDIA_QUALITY_V1.map(({ key, labelHu, axis }) => ({
        key,
        labelHu,
        axis,
      })),
    },
    person: {
      selection: MEDIA_TAG_SELECTION.PERSON,
      entries: plain(MEDIA_PERSON_V1),
    },
  };
}

const KEYS_OF: Record<MediaTagKind, ReadonlySet<string>> = {
  TAXON: new Set(MEDIA_TAXA.map((t) => t.key)),
  EQUIPMENT: new Set(MEDIA_EQUIPMENT_V1.map((t) => t.key)),
  SCENE: new Set(MEDIA_SCENES_V1.map((t) => t.key)),
  QUALITY: new Set(MEDIA_QUALITY_V1.map((t) => t.key)),
  PERSON: new Set(MEDIA_PERSON_V1.map((t) => t.key)),
};

/** Is this key on the kind's list. The only check a tag needs: nothing else ever becomes a tag. */
export function isMediaTagKey(kind: MediaTagKind, key: string): boolean {
  return KEYS_OF[kind]?.has(key) ?? false;
}

/** A taxon and everything under it (a genus and its species, a group and all below): what a taxon search finds. */
export function mediaTaxonWithDescendants(key: string): string[] {
  const found = [key];
  for (let i = 0; i < found.length; i++)
    for (const t of MEDIA_TAXA) if (t.parentKey === found[i]) found.push(t.key);
  return isMediaTagKey("TAXON", key) ? found : [];
}

/** Everything ABOVE a taxon: its genus and its groups up to the root (not the taxon itself). A key not on the list has none. */
export function mediaTaxonAncestors(key: string): string[] {
  const byKey = new Map(MEDIA_TAXA.map((t) => [t.key, t]));
  const found: string[] = [];
  for (
    let at = byKey.get(key)?.parentKey ?? null;
    at !== null && found.length < MEDIA_TAXA.length;
    at = byKey.get(at)?.parentKey ?? null
  )
    found.push(at);
  return found;
}

/** One tag of one picture, as the screen shows it. `rejected` only on an AI tag a person turned down (the row stays). */
export interface MediaTagView {
  id: string;
  kind: MediaTagKind;
  key: string;
  /** The taxon's level; null for every other kind. */
  level: MediaTaxonLevel | null;
  /** The model's confidence; null on a person's tag. */
  confidence: MediaTagConfidence | null;
  source: MediaTagSource;
  rejected: boolean;
}

export interface MediaTagAddInput {
  kind: MediaTagKind;
  key: string;
}

/** What one tagging run did, picture by picture: the cost (tokens) and the time are measured, never estimated. */
/** One taxon of a call's answer: the OS's key, its level on the list and the model's confidence. */
export interface MediaTaggingRunTaxon {
  key: string;
  level: MediaTaxonLevel | null;
  confidence: MediaTagConfidence | null;
}

export interface MediaTaggingRunItem {
  assetId: string;
  status: "DONE" | "REFUSED" | "FAILED" | "SKIPPED";
  /** Why a call refused or failed, as a code (never the model's text). */
  errorCode: string | null;
  tags: number;
  /**
   * What the answer DROPPED and why, as PART:REFUSAL:KEY in a closed form (a key-shaped text or NOT_KEY_SHAPED, never free text), at most 20
   * (card ce7a1796). Empty for a call that was refused, failed or skipped. Never applied as a tag.
   */
  droppedKeys: string[];
  /**
   * The taxon tags this call's answer held, each with the model's confidence (card ce7a1796): the answer of THIS call, whether or not it was applied.
   * Not stored: the applied tags keep the confidence of the FIRST answer that named a key (a later answer does not update it), so a repeated call
   * cannot be read from the tags. Empty for a call that was refused, failed or skipped.
   */
  taxa: MediaTaggingRunTaxon[];
  inputTokens: number | null;
  outputTokens: number | null;
  ms: number | null;
}

export interface MediaTaggingRunResult {
  model: string | null;
  promptVersion: string | null;
  imageSize: "thumbnail" | "preview";
  detail: "low" | "high";
  items: MediaTaggingRunItem[];
}

export interface MediaTaggingRunInput {
  /** The Immich asset ids to tag: one a request (the web proxy's 50 s), under a daily ceiling of paid calls. */
  assetIds: string[];
  imageSize: "thumbnail" | "preview";
  detail: "low" | "high";
  /**
   * Which instruction text the AI service tags with (card ce7a1796): `v1` is the one every live picture was tagged with and the default,
   * `v2` the experiment (the deepest level it can name with at least MEDIUM confidence). The answer's prompt version says which one ran.
   */
  promptVariant?: MediaTaggingPromptVariant;
}

export const MEDIA_TAGGING_PROMPT_VARIANTS = ["v1", "v2"] as const;
export type MediaTaggingPromptVariant =
  (typeof MEDIA_TAGGING_PROMPT_VARIANTS)[number];
