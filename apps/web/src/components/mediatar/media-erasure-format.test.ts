import { describe, expect, it } from "vitest";

import {
  ERASURE_MAX_ASSETS,
  ERASURE_REFERENCE_PATTERN,
  erasureErrorMessage,
  erasureStateLabel,
  erasureTracesLabel,
  parseErasureIds,
} from "./media-erasure-format";

const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";

describe("parseErasureIds: the typed ids", () => {
  it("splits on lines, spaces, commas and semicolons; lower case, once each, in the typed order", () => {
    expect(parseErasureIds(`${A2}\n ${A1.toUpperCase()};${A1}, ${A2}`)).toEqual(
      {
        ids: [A2, A1],
        invalid: [],
        tooMany: false,
      },
    );
  });

  it("what is not an id shape is listed apart, not asked for", () => {
    expect(parseErasureIds(`${A1} IMG_0001.JPG ${A1.slice(0, -1)}`)).toEqual({
      ids: [A1],
      invalid: ["IMG_0001.JPG", A1.slice(0, -1)],
      tooMany: false,
    });
  });

  it("more than the server's limit is too many", () => {
    const ids = Array.from(
      { length: ERASURE_MAX_ASSETS + 1 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    expect(parseErasureIds(ids.join("\n")).tooMany).toBe(true);
    expect(parseErasureIds(ids.slice(1).join("\n")).tooMany).toBe(false);
  });
});

describe("the reference, the state and the sentences", () => {
  it("the reference is the server's own pattern (card 20c3dbe9): a ticket or date id passes, a name does not", () => {
    for (const id of ["LEVEL-2026/12.08", "JEGY-4512", "2026-12-08"])
      expect(ERASURE_REFERENCE_PATTERN.test(id)).toBe(true);
    for (const name of [
      "Kovács Béla",
      "Kovacs Bela",
      "Kovacs.Janos",
      "kovacs-janos",
      "kovács",
      "x".repeat(41),
      "",
    ])
      expect(ERASURE_REFERENCE_PATTERN.test(name)).toBe(false);
  });

  it("done, waiting and overdue read differently", () => {
    expect(erasureStateLabel({ state: "done", overdue: false })).toBe("Kész");
    expect(
      erasureStateLabel({ state: "waiting_in_immich", overdue: false }),
    ).toBe("Az Immich-lépésre vár");
    expect(
      erasureStateLabel({ state: "waiting_in_immich", overdue: true }),
    ).toMatch(/^Lejárt/);
  });

  it("each code has its own sentence, and an unknown one a general one", () => {
    const codes = [
      "preview_changed",
      "unknown_assets",
      "links_pending",
      "not_done",
      "not_found",
    ];
    const sentences = codes.map(erasureErrorMessage);
    expect(new Set(sentences).size).toBe(codes.length);
    expect(sentences).not.toContain(erasureErrorMessage("something_else"));
  });
});

describe("erasureTracesLabel: what the OS keeps of a picture the library no longer shows", () => {
  const none = {
    fileName: null,
    facts: 0,
    tags: 0,
    runs: 0,
    links: 0,
    albumSightings: 0,
    missing: 0,
    shareLinks: 0,
  };
  it("names the tags, the record links and the share links, the rest as data", () => {
    expect(
      erasureTracesLabel({
        ...none,
        tags: 2,
        links: 1,
        shareLinks: 3,
        facts: 1,
      }),
    ).toBe(
      "Az OS-ben: 2 címke, 1 kapcsolat rekordhoz, 3 megosztó link, adatok",
    );
    expect(erasureTracesLabel({ ...none, missing: 1 })).toBe(
      "Az OS-ben: adatok",
    );
  });
});
