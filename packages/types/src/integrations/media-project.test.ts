import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MEDIA_PROJECT_FOLDERS,
  MEDIA_PROJECT_SLUG_MAX,
  isMediaProjectCode,
  isMediaProjectMonth,
  mediaProjectCode,
  mediaProjectOfPath,
  mediaProjectRelativePath,
  mediaProjectSlug,
  mediaProjectTitle,
  mediaProjectTitleProblem,
  youtubeVideoId,
} from "../index.js";

/**
 * THE VIDEO PROJECT'S NAME (task mediatar-projektek-s1; the template: exchange/tartalom/mediatar-projekt-egy-oldal-2026-12-08.md). WHAT TURNS IT
 * RED: an accent (ő and ű too) or a capital left in a folder name; a hyphen at an end or two in a row; a long title cut inside a word when it
 * need not be; a month outside YYYY-MM taken; the eleven folders changed in name or order; a link of another site read as a YouTube video.
 */
describe("the video project's code", () => {
  it("lower case, no accents, hyphens, nothing at either end", () => {
    assert.equal(mediaProjectSlug("Kalcium alapok"), "kalcium-alapok");
    assert.equal(
      mediaProjectSlug("  Árvíztűrő TÜKÖRFÚRÓGÉP – ő, ű!  "),
      "arvizturo-tukorfurogep-o-u",
    );
    assert.equal(mediaProjectSlug("KH / Ca / Mg: 3 mérés"), "kh-ca-mg-3-meres");
    assert.equal(mediaProjectSlug("!!! ???"), "");
  });

  it(`a long title is cut at a hyphen, at most ${MEDIA_PROJECT_SLUG_MAX} characters`, () => {
    const slug = mediaProjectSlug(
      "A kalcium es a magnezium egyensulya a zatonyakvariumban, reszletesen",
    );
    assert.ok(slug.length <= MEDIA_PROJECT_SLUG_MAX, slug);
    assert.equal(slug, "a-kalcium-es-a-magnezium-egyensulya-a");
    // one word longer than the limit: cut, no hyphen at the end
    const long = mediaProjectSlug("x".repeat(60));
    assert.equal(long, "x".repeat(MEDIA_PROJECT_SLUG_MAX));
  });

  it("the code is the month and the short name; the path is the year, then the code", () => {
    assert.equal(
      mediaProjectCode("Kalcium alapok", "2026-12"),
      "2026-12-kalcium-alapok",
    );
    assert.equal(mediaProjectCode("!!!", "2026-12"), null);
    assert.equal(mediaProjectCode("Kalcium", "2026-13"), null);
    assert.equal(
      mediaProjectRelativePath("2026-12-kalcium-alapok"),
      "2026/2026-12-kalcium-alapok",
    );
  });

  it("the title: cleaned the same way on the screen and the server, and refused when empty, too long or without a letter or digit", () => {
    assert.equal(mediaProjectTitle("  Kalcium   alapok "), "Kalcium alapok");
    // an "á" typed as a plus an accent is the same letter
    assert.equal(mediaProjectTitle("Ka\u0301lcium"), "Kálcium");
    assert.equal(mediaProjectTitleProblem("Kalcium alapok"), null);
    assert.equal(mediaProjectTitleProblem(` ${"x".repeat(120)} `), null);
    for (const bad of ["", "   ", "x".repeat(121), "!!! ???", 42, null])
      assert.notEqual(mediaProjectTitleProblem(bad), null, String(bad));
  });

  it("a month is YYYY-MM, 2000 to 2099", () => {
    for (const ok of ["2026-01", "2026-12", "2000-06", "2099-12"])
      assert.equal(isMediaProjectMonth(ok), true, ok);
    for (const bad of [
      "2026-00",
      "2026-13",
      "2026-1",
      "26-12",
      "1999-12",
      "2100-01",
      "2026-12-01",
      202612,
      null,
    ])
      assert.equal(isMediaProjectMonth(bad), false, String(bad));
  });

  it("the eleven folders, in the template's order", () => {
    assert.deepEqual(MEDIA_PROJECT_FOLDERS, [
      "00_projekt",
      "01_nyersanyag",
      "02_proxy",
      "03_kepek",
      "04_hang",
      "05_zene",
      "06_grafika",
      "07_davinci",
      "08_render",
      "09_kozzetetel",
      "10_licenc",
    ]);
  });
});

describe("isMediaProjectCode: the one rule of a project's code (barracuda on #3355)", () => {
  it("a code the OS gives passes; a path, a dot-dot, a capital, a month that is not, or a too long name does not", () => {
    assert.ok(isMediaProjectCode("2026-12-kalcium-alapok"));
    assert.ok(isMediaProjectCode(mediaProjectCode("Hal", "2026-01")!));
    assert.ok(
      isMediaProjectCode(`2026-12-${"a".repeat(MEDIA_PROJECT_SLUG_MAX)}`),
    );
    for (const bad of [
      "",
      "../2026-12-x",
      "2026/2026-12-x",
      "2026-12-X",
      "2026-13-x",
      "1999-12-x",
      "2026-12-",
      "2026-12--x",
      `2026-12-${"a".repeat(MEDIA_PROJECT_SLUG_MAX + 1)}`,
    ])
      assert.ok(!isMediaProjectCode(bad), bad);
  });
});

describe("youtubeVideoId", () => {
  it("reads the id from the id itself and from the usual links", () => {
    for (const input of [
      "dQw4w9WgXcQ",
      " dQw4w9WgXcQ ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtube.com/watch?feature=share&v=dQw4w9WgXcQ",
      "youtube.com/watch?v=dQw4w9WgXcQ",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ?si=abc",
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "https://www.youtube.com/live/dQw4w9WgXcQ",
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
    ])
      assert.equal(youtubeVideoId(input), "dQw4w9WgXcQ", input);
  });

  it("anything else is null", () => {
    for (const input of [
      "",
      "dQw4w9WgXc",
      "dQw4w9WgXcQQ",
      "https://vimeo.com/watch?v=dQw4w9WgXcQ",
      "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=short",
      "https://www.youtube.com/channel/UCabcdefghijk",
      "https://www.youtube.com/",
    ])
      assert.equal(youtubeVideoId(input), null, input);
  });
});

/**
 * WHICH PROJECT FOLDER A LIBRARY FILE LIES IN (slice 3). WHAT TURNS IT RED: a near name taken (other case, a code with an accent or a
 * space, a year that is not the code's, a folder off the template, `08xrender` as the library's LIKE would take it); the file's own
 * name read as a folder; a subfolder of a project folder not counted in it.
 */
describe("mediaProjectOfPath", () => {
  it("the first YYYY/code/folder run, under any mount point, subfolders included", () => {
    for (const [path, folder] of [
      [
        "/mnt/nas/projektek/2026/2026-12-kalcium-alapok/08_render/k.mp4",
        "08_render",
      ],
      ["/data/2026/2026-12-kalcium-alapok/03_kepek/sub/dir/k.jpg", "03_kepek"],
      ["2026/2026-12-kalcium-alapok/09_kozzetetel/borito.png", "09_kozzetetel"],
      ["/x/2026/2026-12-kalcium-alapok/10_licenc/a.pdf", "10_licenc"],
    ] as const)
      assert.deepEqual(
        mediaProjectOfPath(path),
        { code: "2026-12-kalcium-alapok", folder },
        path,
      );
  });

  it("a near name is none", () => {
    for (const path of [
      "/mnt/2026/2026-12-kalcium-alapok/08xrender/k.mp4",
      "/mnt/2026/2026-12-kalcium-alapok/08_RENDER/k.mp4",
      "/mnt/2026/2026-12-KALCIUM-alapok/08_render/k.mp4",
      "/mnt/2026/2026-12-kálcium/08_render/k.mp4",
      "/mnt/2025/2026-12-kalcium-alapok/08_render/k.mp4",
      "/mnt/2026/2026-13-kalcium/08_render/k.mp4",
      "/mnt/2026/2026-12-kalcium--alapok/08_render/k.mp4",
      "/mnt/2026/2026-12-/08_render/k.mp4",
      "/mnt/2026/2026-12-kalcium-alapok/08_render",
      "/mnt/2026/2026-12-kalcium-alapok/k.mp4",
      `/mnt/2026/2026-12-${"x".repeat(41)}/08_render/k.mp4`,
      "upload/library/admin/2026/2026-12-08/IMG_1.jpg",
      "",
    ])
      assert.equal(mediaProjectOfPath(path), null, path);
  });
});
