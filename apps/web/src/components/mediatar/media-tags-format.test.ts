import { describe, expect, it } from "vitest";
import type { MediaTagVocabulary, MediaTagView } from "@acropora/types";

import { mediaSearchParams, hasMediaFilters } from "./mediatar-format";
import { parseTagList, withoutTag, withTag } from "./media-tags-format";
import {
  kindOf,
  parseTagFilter,
  splitTags,
  tagErrorMessage,
  tagFilterGroups,
  tagFilterValue,
  tagLabel,
  tagLatin,
  vocabularyKeyOf,
} from "./media-tags-format";

/** A címke-szerződés tiszta függvényei (os-mediatar-menu; nautilus 68088 és 68107). */
const vocabulary: MediaTagVocabulary = {
  version: "media-vocabulary/v1",
  taxon: {
    selection: "multi",
    entries: [
      {
        key: "ACROPORA",
        labelHu: "Acropora",
        labelLatin: "Acropora",
        level: "GENUS",
      },
      {
        key: "ACROPORA_MILLEPORA",
        labelHu: "Acropora millepora",
        labelLatin: "Acropora millepora",
        parentKey: "ACROPORA",
        level: "SPECIES",
      },
    ],
  },
  equipment: {
    selection: "multi",
    entries: [{ key: "VILAGITAS", labelHu: "Világítás" }],
  },
  scene: { selection: "single", entries: [] },
  quality: {
    selection: "single",
    entries: [{ key: "SHARP", labelHu: "Éles", axis: "SHARPNESS" }],
  },
  person: {
    selection: "single",
    entries: [{ key: "NONE", labelHu: "Nincs ember a képen" }],
  },
};

const baseFilters = {
  text: "",
  type: "" as const,
  takenAfter: "",
  takenBefore: "",
  city: "",
  album: "",
  tags: "",
};

describe("a fajta és a szótár tulajdonsága egymás nagy- és kisbetűs alakja", () => {
  it("TAXON <-> taxon, minden fajtára", () => {
    for (const kind of [
      "TAXON",
      "EQUIPMENT",
      "SCENE",
      "QUALITY",
      "PERSON",
    ] as const) {
      expect(vocabularyKeyOf(kind)).toBe(kind.toLowerCase());
      expect(kindOf(vocabularyKeyOf(kind))).toBe(kind);
    }
  });
});

describe("a címke magyar neve", () => {
  it("a szótárból jön, a latin név külön, és ami nincs a szótárban, a kulcs marad (nem tűnik el)", () => {
    expect(tagLabel(vocabulary, "EQUIPMENT", "VILAGITAS")).toBe("Világítás");
    expect(tagLabel(vocabulary, "TAXON", "ACROPORA_MILLEPORA")).toBe(
      "Acropora millepora",
    );
    expect(tagLatin(vocabulary, "TAXON", "ACROPORA")).toBe("Acropora");
    expect(tagLatin(vocabulary, "EQUIPMENT", "VILAGITAS")).toBeNull();
    expect(tagLabel(vocabulary, "TAXON", "UJ_FAJ_V2")).toBe("UJ_FAJ_V2");
  });
});

describe("az aktív és az elutasított címkék külön", () => {
  it("a rejected jelző választja szét őket, a sorrend marad", () => {
    const tag = (id: string, rejected: boolean): MediaTagView => ({
      id,
      kind: "SCENE",
      key: "X",
      level: null,
      confidence: "HIGH",
      source: "AI",
      rejected,
    });
    const { active, rejected } = splitTags([
      tag("a", false),
      tag("b", true),
      tag("c", false),
    ]);
    expect(active.map((t) => t.id)).toEqual(["a", "c"]);
    expect(rejected.map((t) => t.id)).toEqual(["b"]);
  });
});

describe("a keresés címke-szűrője", () => {
  it("<FAJTA>:<KULCS> alakban jön és megy, és csak ilyenből lesz szűrő", () => {
    expect(tagFilterValue("taxon", "ACROPORA")).toBe("TAXON:ACROPORA");
    expect(parseTagFilter("TAXON:ACROPORA")).toEqual({
      kind: "taxon",
      key: "ACROPORA",
    });
    expect(parseTagFilter("PERSON:NONE")).toEqual({
      kind: "person",
      key: "NONE",
    });
    // a kulcsban lehet kettőspont is: csak az első választ el
    expect(parseTagFilter("TAXON:A:B")?.key).toBe("A:B");
    for (const bad of [
      "",
      null,
      undefined,
      "taxon:acropora",
      "TAXON",
      "TAXON:",
      ":X",
      "ORDER:1",
    ])
      expect(parseTagFilter(bad), String(bad)).toBeNull();
  });

  it("a választólista fajtánként csoportosít, az üres fajta kimarad, a címkék magyarul vannak", () => {
    const groups = tagFilterGroups(vocabulary);
    expect(groups.map((g) => g.kind)).toEqual([
      "taxon",
      "equipment",
      "quality",
      "person",
    ]);
    expect(groups[0]!.options[1]).toEqual({
      value: "TAXON:ACROPORA_MILLEPORA",
      label: "Acropora millepora",
    });
  });

  it("a címke-szűrő egyedül megy a kérésbe: a többi szűrő nem, és az oldal és a méret igen", () => {
    const query = mediaSearchParams(
      {
        ...baseFilters,
        text: "koral",
        city: "Szeged",
        type: "VIDEO",
        tags: "TAXON:ACROPORA",
      },
      2,
    );
    expect(Object.fromEntries(query)).toEqual({
      page: "2",
      size: "48",
      tags: "TAXON:ACROPORA",
    });
  });

  it("a címke is szűrőnek számít (a szűrők törlése gomb miatt)", () => {
    expect(hasMediaFilters(baseFilters)).toBe(false);
    expect(hasMediaFilters({ ...baseFilters, tags: "TAXON:ACROPORA" })).toBe(
      true,
    );
  });
});

describe("a címke-művelet hibája mondatban", () => {
  it("minden állapotra más mondat, és a szerver szövege nem jelenik meg", () => {
    const messages = [403, 400, 404, 500, null].map((s) => tagErrorMessage(s));
    expect(new Set(messages).size).toBe(4);
    expect(messages.every((m) => /[a-záéíóöőúüű]/.test(m))).toBe(true);
  });
});

describe("több címke együtt (5fe0bd74)", () => {
  it("a lista bővül és szűkül; egy címke egyszer szerepel, legfeljebb tíz; a régi egycímkés cím ugyanígy olvasható", () => {
    let tags = withTag("", { kind: "TAXON", key: "ACROPORA" });
    tags = withTag(tags, { kind: "SCENE", key: "AKVARIUM" });
    tags = withTag(tags, { kind: "TAXON", key: "ACROPORA" });
    expect(tags).toBe("TAXON:ACROPORA,SCENE:AKVARIUM");
    expect(withoutTag(tags, { kind: "TAXON", key: "ACROPORA" })).toBe(
      "SCENE:AKVARIUM",
    );
    expect(parseTagList("TAXON:ACROPORA")).toEqual([
      { kind: "TAXON", key: "ACROPORA" },
    ]);
    expect(parseTagList("hibás")).toEqual([]);
    let ten = "";
    for (let i = 0; i < 11; i++)
      ten = withTag(ten, { kind: "SCENE", key: `K${i}` });
    expect(parseTagList(ten)).toHaveLength(10);
  });

  it("a kérésbe a tags megy; a match=any csak két címkétől, a mind (alapértelmezés) nem; a rendezés mindkét úton", () => {
    const two = mediaSearchParams(
      {
        ...baseFilters,
        tags: "TAXON:ACROPORA,SCENE:AKVARIUM",
        match: "any",
        sort: "name",
      },
      1,
    );
    expect(Object.fromEntries(two)).toEqual({
      page: "1",
      size: "48",
      tags: "TAXON:ACROPORA,SCENE:AKVARIUM",
      match: "any",
      sort: "name",
    });
    expect(
      mediaSearchParams(
        { ...baseFilters, tags: "TAXON:ACROPORA", match: "any" },
        1,
      ).has("match"),
    ).toBe(false);
    expect(
      mediaSearchParams(
        { ...baseFilters, tags: "TAXON:ACROPORA,SCENE:AKVARIUM", match: "all" },
        1,
      ).has("match"),
    ).toBe(false);
    expect(
      mediaSearchParams({ ...baseFilters, sort: "oldest" }, 1).get("sort"),
    ).toBe("oldest");
  });
});
