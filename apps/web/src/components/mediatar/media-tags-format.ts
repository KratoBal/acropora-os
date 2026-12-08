import {
  MEDIA_TAG_EXPRESSION_MAX_TERMS,
  MEDIA_TAG_KINDS,
  formatMediaTagTerms,
  parseMediaTagTerms,
  type MediaTagConfidence,
  type MediaTagKind,
  type MediaTagTerm,
  type MediaTagView,
  type MediaTagVocabulary,
} from "@acropora/types";

/** A Mediatár címkéinek tiszta függvényei (a szerződés: os-mediatar-menu, nautilus 68088): a szótár-kulcsok, a magyar címkék, a szűrő alakja. */

/** A szótár tulajdonságának neve a címke fajtájából: a fajták nagybetűsek (TAXON), a szótár tulajdonságai kisbetűsek (taxon); a bejegyzések kulcsai nagybetűsek. */
export type MediaTagVocabularyKey = Exclude<
  keyof MediaTagVocabulary,
  "version"
>;

export const MEDIA_TAG_VOCABULARY_KEYS: readonly MediaTagVocabularyKey[] = [
  "taxon",
  "equipment",
  "scene",
  "quality",
  "person",
];

export const vocabularyKeyOf = (kind: MediaTagKind): MediaTagVocabularyKey =>
  kind.toLowerCase() as MediaTagVocabularyKey;

export const kindOf = (key: MediaTagVocabularyKey): MediaTagKind =>
  key.toUpperCase() as MediaTagKind;

export const MEDIA_TAG_KIND_LABELS: Record<MediaTagVocabularyKey, string> = {
  taxon: "Faj vagy csoport",
  equipment: "Eszköz",
  scene: "Jelenet",
  quality: "Minőség",
  person: "Ember a képen",
};

export const MEDIA_TAG_CONFIDENCE_LABELS: Record<MediaTagConfidence, string> = {
  HIGH: "biztos",
  MEDIUM: "valószínű",
  LOW: "bizonytalan",
};

/** A címke magyar neve a szótárból; ami nincs a szótárban (egy újabb verzió kulcsa), a kulcs maga marad, nem tűnik el. */
export function tagLabel(
  vocabulary: MediaTagVocabulary,
  kind: MediaTagKind,
  key: string,
): string {
  return (
    vocabulary[vocabularyKeyOf(kind)]?.entries.find((e) => e.key === key)
      ?.labelHu ?? key
  );
}

/** A címke latin neve, ha van (a chip súgója). */
export function tagLatin(
  vocabulary: MediaTagVocabulary,
  kind: MediaTagKind,
  key: string,
): string | null {
  return (
    vocabulary[vocabularyKeyOf(kind)]?.entries.find((e) => e.key === key)
      ?.labelLatin ?? null
  );
}

/** Az aktív és az elutasított címkék külön: az elutasított az ember „nem”-je, szürkítve marad látszani. */
export function splitTags(tags: readonly MediaTagView[]): {
  active: MediaTagView[];
  rejected: MediaTagView[];
} {
  return {
    active: tags.filter((tag) => !tag.rejected),
    rejected: tags.filter((tag) => tag.rejected),
  };
}

/**
 * A keresés `tag` szűrője: `<FAJTA>:<KULCS>` (TAXON:ACROPORA): a fajta és a kulcs is a szerződés nagybetűs alakja (nautilus 68107). Más
 * alakból nem lesz szűrő: a szerver úgysem érti.
 */
export function parseTagFilter(
  value: string | null | undefined,
): { kind: MediaTagVocabularyKey; key: string } | null {
  if (!value) return null;
  const at = value.indexOf(":");
  if (at <= 0) return null;
  const kind = value.slice(0, at);
  const key = value.slice(at + 1);
  if (!(MEDIA_TAG_KINDS as readonly string[]).includes(kind) || !key)
    return null;
  return { kind: vocabularyKeyOf(kind as MediaTagKind), key };
}

export const tagFilterValue = (
  kind: MediaTagVocabularyKey,
  key: string,
): string => `${kindOf(kind)}:${key}`;

/** A szűrő választólistája: fajtánként csoportosítva, a szótár sorrendjében, magyar címkékkel. */
export function tagFilterGroups(vocabulary: MediaTagVocabulary): {
  kind: MediaTagVocabularyKey;
  label: string;
  options: { value: string; label: string }[];
}[] {
  return MEDIA_TAG_VOCABULARY_KEYS.map((kind) => ({
    kind,
    label: MEDIA_TAG_KIND_LABELS[kind],
    options: (vocabulary[kind]?.entries ?? []).map((entry) => ({
      value: tagFilterValue(kind, entry.key),
      label: entry.labelHu,
    })),
  })).filter((group) => group.options.length > 0);
}

/** Egy címke-művelet hibája mondatban (a szerver szövege angol, és nem neki való). */
export function tagErrorMessage(status: number | null | undefined): string {
  if (status === 403) return "Ehhez a művelethez nincs jogod.";
  if (status === 400)
    return "Ez a címke nem érvényes, vagy erre a címkére ez a művelet nem alkalmazható.";
  if (status === 404) return "Ez a kép vagy címke már nincs meg.";
  return "A címke módosítása nem sikerült. Próbáld újra.";
}

/**
 * A TÖBB CÍMKÉS SZŰRŐ (kártya 5fe0bd74): a cím `tags` paramétere vesszős listaként, a közös `parseMediaTagTerms`-szel olvasva (a
 * szerver ugyanazt olvassa). Egy hibás vagy üres lista nem szűrő. A régi, egycímkés cím (`tag=`) ugyanígy olvasható.
 */
export function parseTagList(value: string | null | undefined): MediaTagTerm[] {
  return value ? (parseMediaTagTerms(value) ?? []) : [];
}

/** A lista egy címkével bővítve (ha még nincs benne, és belefér a tízbe). */
export function withTag(value: string, term: MediaTagTerm): string {
  const terms = parseTagList(value);
  if (
    terms.some((t) => t.kind === term.kind && t.key === term.key) ||
    terms.length >= MEDIA_TAG_EXPRESSION_MAX_TERMS
  )
    return formatMediaTagTerms(terms);
  return formatMediaTagTerms([...terms, term]);
}

/** A lista egy címke nélkül. */
export function withoutTag(value: string, term: MediaTagTerm): string {
  return formatMediaTagTerms(
    parseTagList(value).filter(
      (t) => !(t.kind === term.kind && t.key === term.key),
    ),
  );
}
