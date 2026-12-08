import { describe, expect, it } from "vitest";
import type {
  MediaAssetCollectionState,
  MediaTagVocabulary,
} from "@acropora/types";

import {
  collectionErrorMessage,
  collectionNameOf,
  isCollectionMember,
  liveLinksWarning,
  memberActions,
  ruleText,
} from "./media-collections-format";

const VOCABULARY = {
  version: 2,
  taxon: {
    entries: [{ key: "SURGEONFISH", labelHu: "doktorhal", labelLatin: null }],
  },
  equipment: { entries: [] },
  scene: {
    entries: [{ key: "CLOSE_UP", labelHu: "közeli", labelLatin: null }],
  },
  quality: { entries: [] },
  person: { entries: [] },
} as unknown as MediaTagVocabulary;

describe("ruleText", () => {
  it("joins the labels with 'és' for all and 'vagy' for any, and keeps the key of a tag the vocabulary does not know", () => {
    const terms = [
      { kind: "TAXON" as const, key: "SURGEONFISH" },
      { kind: "SCENE" as const, key: "CLOSE_UP" },
      { kind: "SCENE" as const, key: "NEWER_KEY" },
    ];
    expect(ruleText({ match: "all", terms }, VOCABULARY)).toBe(
      "doktorhal és közeli és NEWER_KEY",
    );
    expect(
      ruleText({ match: "any", terms: terms.slice(0, 2) }, VOCABULARY),
    ).toBe("doktorhal vagy közeli");
    expect(ruleText({ match: "any", terms: terms.slice(0, 1) }, null)).toBe(
      "SURGEONFISH",
    );
  });
});

describe("memberActions", () => {
  const label = (state: MediaAssetCollectionState, matches: boolean) =>
    memberActions(state, matches).map((a) =>
      a.kind === "set" ? `${a.label}:${a.mode}` : `${a.label}:clear`,
    );

  it("offers, for each of the four states and whether the rule matches, exactly the moves that change something", () => {
    expect(label("IN_BY_RULE", true)).toEqual(["Kiveszem:EXCLUDE"]);
    expect(label("IN_BY_HAND", true)).toEqual([
      "Kiveszem:EXCLUDE",
      "Vissza a szabályhoz:clear",
    ]);
    // put in by hand and the rule does not bring it: taking it out is deleting the hand row, not a second row
    expect(label("IN_BY_HAND", false)).toEqual(["Kiveszem:clear"]);
    expect(label("OUT_BY_HAND", true)).toEqual(["Visszateszem:clear"]);
    expect(label("OUT_BY_HAND", false)).toEqual([
      "Betenném:INCLUDE",
      "Vissza a szabályhoz:clear",
    ]);
    expect(label("NOT_IN", false)).toEqual(["Betenném:INCLUDE"]);
  });

  it("a member is exactly IN_BY_RULE or IN_BY_HAND", () => {
    expect(
      (["IN_BY_RULE", "IN_BY_HAND", "OUT_BY_HAND", "NOT_IN"] as const).map(
        isCollectionMember,
      ),
    ).toEqual([true, true, false, false]);
  });
});

describe("the name and the errors", () => {
  it("the name is trimmed and one-spaced, as the server reads it", () => {
    expect(collectionNameOf("  Doktor   halak ")).toBe("Doktor halak");
  });

  it("each server code has its own Hungarian sentence, and a status without a code has one too", () => {
    const codes = [
      "name_taken",
      "invalid_expression",
      "invalid_collection",
      "collection_corrupt",
    ].map((code) => collectionErrorMessage(400, code));
    expect(new Set(codes).size).toBe(4);
    expect(collectionErrorMessage(403)).toMatch(/nincs jogod/);
    expect(collectionErrorMessage(404)).toMatch(/már nincs meg/);
    expect(collectionErrorMessage(500)).toMatch(/nem sikerült/);
    expect(codes.every((text) => !/[a-z]+_[a-z]+/.test(text))).toBe(true);
  });
});

describe("liveLinksWarning", () => {
  it("speaks only where the picture is NOT in the collection and a live link still shows it, with the number", () => {
    expect(liveLinksWarning("OUT_BY_HAND", 1)).toMatch(
      /még 1 élő linken látszik/,
    );
    expect(liveLinksWarning("NOT_IN", 3)).toMatch(/még 3 élő linken látszik/);
    for (const state of ["IN_BY_RULE", "IN_BY_HAND"] as const)
      expect(liveLinksWarning(state, 2)).toBeNull();
    for (const state of ["OUT_BY_HAND", "NOT_IN"] as const) {
      expect(liveLinksWarning(state, 0)).toBeNull();
      expect(liveLinksWarning(state, -1)).toBeNull();
    }
  });
});
