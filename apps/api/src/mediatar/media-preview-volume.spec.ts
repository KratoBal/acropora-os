import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MEDIA_PREVIEW_VOLUME_THRESHOLDS,
  MediaPreviewVolume,
  type MediaPreviewVolumeRepository,
} from "./media-preview-volume.js";

/*
  THE VOLUME OF PREVIEW-SIZE PICTURES (barracuda's P3, card 312cc583). WHAT TURNS THIS RED: a level that writes no audit row, or a row at every
  picture after it; the count of one person leaking into another's; the count of yesterday carried into today; a failed audit write breaking the
  picture (the note must never throw); a level counted from the wrong size (the route counts previews only: mediatar.controller.spec.ts).
*/
const ME = "11111111-1111-4111-8111-111111111111";
const YOU = "22222222-2222-4222-8222-222222222222";
const NOON = new Date("2026-12-09T10:00:00Z");

function volume(fail = false) {
  const rows: { userId: string; day: string; threshold: number }[] = [];
  const repository = {
    record: async (userId: string, day: string, threshold: number) => {
      if (fail) throw new Error("the audit table is down");
      rows.push({ userId, day, threshold });
    },
  } as unknown as MediaPreviewVolumeRepository;
  return { volume: new MediaPreviewVolume(repository), rows };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("MediaPreviewVolume", () => {
  it("one audit row at each level, exactly when the count reaches it, and none at the pictures between", async () => {
    const { volume: v, rows } = volume();
    const [first, second] = MEDIA_PREVIEW_VOLUME_THRESHOLDS;
    for (let i = 1; i < first; i += 1) v.note(ME, NOON);
    await flush();
    assert.equal(rows.length, 0, "just under the first level: nothing");
    v.note(ME, NOON);
    await flush();
    assert.deepEqual(rows, [
      { userId: ME, day: "2026-12-09", threshold: first },
    ]);
    for (let i = first + 1; i <= second; i += 1) v.note(ME, NOON);
    await flush();
    assert.deepEqual(
      rows.map((r) => r.threshold),
      [first, second],
    );
    v.note(ME, NOON);
    await flush();
    assert.equal(rows.length, 2, "past the last level: nothing more");
  });

  it("the count is per person, and a new Budapest day starts it over", async () => {
    const { volume: v, rows } = volume();
    const first = MEDIA_PREVIEW_VOLUME_THRESHOLDS[0];
    for (let i = 0; i < first - 1; i += 1) {
      v.note(ME, NOON);
      v.note(YOU, NOON);
    }
    await flush();
    assert.equal(
      rows.length,
      0,
      "each is one under: the counts are not summed",
    );
    v.note(ME, NOON);
    await flush();
    assert.deepEqual(
      rows.map((r) => r.userId),
      [ME],
    );
    // the next day (Budapest): yesterday's count is gone, so one more picture is the first of the day
    assert.equal(v.note(ME, new Date("2026-12-10T10:00:00Z")), 1);
    // 23:30 UTC is already the next Budapest day
    assert.equal(v.note(YOU, new Date("2026-12-09T23:30:00Z")), 1);
  });

  it("a failed audit write never throws: the picture is served all the same", async () => {
    const { volume: v } = volume(true);
    const first = MEDIA_PREVIEW_VOLUME_THRESHOLDS[0];
    for (let i = 0; i < first; i += 1) v.note(ME, NOON);
    await flush();
    assert.equal(v.note(ME, NOON), first + 1);
  });
});
