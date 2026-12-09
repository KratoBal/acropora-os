import { describe, expect, it } from "vitest";

import {
  MEDIA_PAGE_SIZE,
  formatDuration,
  formatFileSize,
  formatTaken,
  OWN_PICTURES,
  effectiveAlbum,
  hasMediaFilters,
  linkTarget,
  mediaErrorMessage,
  mediaSearchParams,
  type MediaFilters,
  isFreshUpload,
} from "./mediatar-format";

const NONE: MediaFilters = {
  text: "",
  type: "",
  takenAfter: "",
  takenBefore: "",
  city: "",
  album: "",
  tags: "",
};

describe("mediaSearchParams: only what was filled in goes into the request", () => {
  it("an empty search is the page and the size, nothing else", () => {
    expect(mediaSearchParams(NONE, 1).toString()).toBe(
      `page=1&size=${MEDIA_PAGE_SIZE}`,
    );
  });

  it("the filters are trimmed, the day limits cover the whole day, an unfinished date is dropped", () => {
    const q = mediaSearchParams(
      {
        text: "  koral ",
        type: "VIDEO",
        takenAfter: "2026-06-01",
        takenBefore: "2026-06-30",
        city: " Szeged ",
        album: "",
        tags: "",
      },
      3,
    );
    expect(Object.fromEntries(q)).toEqual({
      page: "3",
      size: String(MEDIA_PAGE_SIZE),
      text: "koral",
      type: "VIDEO",
      takenAfter: "2026-06-01T00:00:00.000Z",
      takenBefore: "2026-06-30T23:59:59.999Z",
      city: "Szeged",
    });
    expect(
      mediaSearchParams({ ...NONE, takenAfter: "2026-06" }, 1).has(
        "takenAfter",
      ),
    ).toBe(false);
  });

  it("an album goes in as albumId next to the other filters, and next to a tag, which leaves the other filters out", () => {
    const album = "00000000-0000-4000-9000-000000000001";
    expect(
      Object.fromEntries(
        mediaSearchParams({ ...NONE, album: ` ${album} `, city: "Szeged" }, 1),
      ),
    ).toEqual({
      page: "1",
      size: String(MEDIA_PAGE_SIZE),
      city: "Szeged",
      albumId: album,
    });
    expect(
      Object.fromEntries(
        mediaSearchParams(
          { ...NONE, album, tags: "TAXON:ACROPORA", city: "Szeged", text: "x" },
          1,
        ),
      ),
    ).toEqual({
      page: "1",
      size: String(MEDIA_PAGE_SIZE),
      tags: "TAXON:ACROPORA",
      albumId: album,
    });
    expect(
      mediaSearchParams(
        { ...NONE, album: OWN_PICTURES, tags: "TAXON:ACROPORA" },
        1,
      ).has("albumId"),
    ).toBe(false);
  });

  it("hasMediaFilters sees every filter, and blanks do not count", () => {
    expect(hasMediaFilters(NONE)).toBe(false);
    expect(hasMediaFilters({ ...NONE, text: "  " })).toBe(false);
    for (const patch of [
      { text: "x" },
      { type: "IMAGE" as const },
      { takenAfter: "2026-01-01" },
      { takenBefore: "2026-01-01" },
      { city: "Pécs" },
      { album: "00000000-0000-4000-9000-000000000001" },
    ])
      expect(
        hasMediaFilters({ ...NONE, ...patch }),
        JSON.stringify(patch),
      ).toBe(true);
  });
});

describe("mediaErrorMessage: every code its own sentence, never the server's text", () => {
  it("names the fix for each code", () => {
    const codes = [
      "not_configured",
      "unauthorized",
      "forbidden",
      "unreachable",
      "timeout",
      "upstream_error",
      "bad_response",
      "invalid_query",
      "not_found",
      "album_not_found",
    ];
    const sentences = codes.map(mediaErrorMessage);
    // unreachable and timeout share one: the same fix (try again)
    expect(new Set(sentences).size).toBe(codes.length - 1);
    for (const s of sentences) expect(s).toMatch(/[áéíóöőúüű]/);
    expect(mediaErrorMessage(undefined)).toBe("A fotótár nem érhető el.");
    expect(mediaErrorMessage("something-new")).toBe("A fotótár nem érhető el.");
  });
});

describe("the display formats", () => {
  it("formatTaken reads the local time from the text, no time zone shift", () => {
    expect(formatTaken("2026-06-12T10:15:00.000Z")).toBe("2026. 06. 12. 10:15");
    expect(formatTaken("2026-06-12 10:15:00")).toBe("2026. 06. 12. 10:15");
    expect(formatTaken("nem dátum")).toBe("nem dátum");
  });

  it("formatFileSize: KB under a megabyte (at least 1), then MB with one decimal; empty for a missing size", () => {
    expect(formatFileSize(null)).toBe("");
    expect(formatFileSize(10)).toBe("1 KB");
    expect(formatFileSize(512 * 1024)).toBe("512 KB");
    expect(formatFileSize(4_100_000)).toMatch(/^3,9 MB$/);
  });

  it("formatDuration: minutes and two-digit seconds; empty for a picture", () => {
    expect(formatDuration(null)).toBe("");
    expect(formatDuration(12_000)).toBe("0:12");
    expect(formatDuration(75_400)).toBe("1:15");
  });
});

describe("linkTarget: hová mutat egy kapcsolat", () => {
  it("a termék, a hibajegy és a munkalap a saját oldalára, a törölt rekord a maga nevén", () => {
    expect(
      linkTarget({
        subjectType: "PRODUCT",
        subjectId: "p1",
        subjectLabel: "Acropora",
      }),
    ).toEqual({
      href: "/products/p1",
      text: "Acropora",
      gone: false,
    });
    expect(
      linkTarget({
        subjectType: "SERVICE_JOB",
        subjectId: "j1",
        subjectLabel: "SZ-1",
      }),
    ).toEqual({
      href: "/szerviz/hibajegyek/j1",
      text: "Hibajegy: SZ-1",
      gone: false,
    });
    expect(
      linkTarget({
        subjectType: "WORKSHEET",
        subjectId: "w1",
        subjectLabel: "MK-1",
      }),
    ).toEqual({
      href: "/szerviz/munkalapok/w1",
      text: "Munkalap: MK-1",
      gone: false,
    });
    // an id with a slash or a question mark stays ONE path segment
    for (const [kind, base] of [
      ["PRODUCT", "/products/"],
      ["SERVICE_JOB", "/szerviz/hibajegyek/"],
      ["WORKSHEET", "/szerviz/munkalapok/"],
    ] as const)
      expect(
        linkTarget({
          subjectType: kind,
          subjectId: "a/b?c#d",
          subjectLabel: "x",
        }).href,
      ).toBe(`${base}a%2Fb%3Fc%23d`);
    for (const [kind, text] of [
      ["PRODUCT", "Törölt termék"],
      ["SERVICE_JOB", "Törölt hibajegy"],
      ["WORKSHEET", "Törölt munkalap"],
    ] as const)
      expect(
        linkTarget({ subjectType: kind, subjectId: "x", subjectLabel: null }),
      ).toMatchObject({
        text,
        gone: true,
      });
  });
});

describe("effectiveAlbum: where a search looks when nothing is chosen", () => {
  const albums = [
    { id: "a1", assetCount: 3 },
    { id: "a2", assetCount: 5 },
  ];
  it("the chosen album wins, else the first album of the library, else the own pictures", () => {
    expect(effectiveAlbum("a2", albums)).toBe("a2");
    expect(effectiveAlbum("", albums)).toBe("a1");
    expect(effectiveAlbum("", [])).toBe(OWN_PICTURES);
    expect(effectiveAlbum(OWN_PICTURES, albums)).toBe(OWN_PICTURES);
  });

  it("an empty album is skipped: the first album with pictures is the default", () => {
    // the live order on 2026-12-09: the OS upload album (0 pictures), then the library album (93)
    const live = [
      { id: "upload", assetCount: 0 },
      { id: "library", assetCount: 93 },
    ];
    expect(effectiveAlbum("", live)).toBe("library");
    // a chosen empty album is still the user's choice
    expect(effectiveAlbum("upload", live)).toBe("upload");
  });

  it("when every album is empty, the first one stays the default", () => {
    expect(
      effectiveAlbum("", [
        { id: "e1", assetCount: 0 },
        { id: "e2", assetCount: 0 },
      ]),
    ).toBe("e1");
  });

  it("the own pictures go to the server as no album at all, never as albumId=own", () => {
    expect(
      mediaSearchParams({ ...NONE, album: OWN_PICTURES }, 1).has("albumId"),
    ).toBe(false);
  });
});

describe("isFreshUpload (56d7a410)", () => {
  const now = Date.UTC(2026, 11, 8, 12, 40, 0);
  it("the OS's own generated name within ten minutes is fresh; older, from the future, or any other name is not", () => {
    expect(isFreshUpload("acropora-20261208-123443-f25a2a.jpg", now)).toBe(
      true,
    );
    expect(isFreshUpload("acropora-20261208-123001-f25a2a.heic", now)).toBe(
      true,
    );
    expect(isFreshUpload("acropora-20261208-122959-f25a2a.jpg", now)).toBe(
      false,
    );
    expect(isFreshUpload("acropora-20261208-124200-f25a2a.jpg", now)).toBe(
      false,
    );
    expect(isFreshUpload("IMG_1234.JPG", now)).toBe(false);
    expect(
      isFreshUpload("acropora-20261208-123443-f25a2a-masolat.jpg", now),
    ).toBe(false);
  });
});
