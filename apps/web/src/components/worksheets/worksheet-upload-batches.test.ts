import { DOCUMENT_UPLOAD_LIMITS } from "@acropora/types";
import { describe, expect, it } from "vitest";

import {
  planUploadBatches,
  UPLOAD_BATCH_MAX_BYTES,
} from "./worksheet-upload-batches";

const MIB = 1024 * 1024;
const file = (name: string, size: number) => {
  const f = new File(["x"], name, { type: "image/jpeg" });
  Object.defineProperty(f, "size", { value: size });
  return f;
};
const bytesOf = (batch: File[]) => batch.reduce((n, f) => n + f.size, 0);

/*
  MI PIROSÍT (barracuda, #3415): ha minden fájl egy kérésbe kerül (a 12 db 6 MiB egy 72 MiB-os kérés, a proxy 64 MiB fölött mindent eldob); ha egy köteg
  tíznél több fájlt vagy a határnál több bájtot kap; ha a 10 MiB fölötti fájl elindul; ha a sorrend vagy a darabszám elvész.
*/
describe("planUploadBatches", () => {
  it("12 darab 6 MiB-os fotó két kérés, mindegyik a bájt-határ alatt és legfeljebb tíz fájllal", () => {
    const files = Array.from({ length: 12 }, (_, i) =>
      file(`f${i}.jpg`, 6 * MIB),
    );
    const { batches, tooLarge } = planUploadBatches(files);
    expect(tooLarge).toEqual([]);
    expect(batches.length).toBe(2);
    for (const batch of batches) {
      expect(bytesOf(batch)).toBeLessThanOrEqual(UPLOAD_BATCH_MAX_BYTES);
      expect(batch.length).toBeLessThanOrEqual(DOCUMENT_UPLOAD_LIMITS.files);
    }
    expect(batches.flat()).toEqual(files);
  });

  it("a tíz fájlos határ a kis fájlokat is köteggé bontja", () => {
    const files = Array.from({ length: 25 }, (_, i) => file(`k${i}.jpg`, 1000));
    expect(planUploadBatches(files).batches.map((b) => b.length)).toEqual([
      10, 10, 5,
    ]);
  });

  it("a 10 MiB fölötti fájl kimarad és a nevén szerepel, a többi megy", () => {
    const big = file("nagy.pdf", 12 * MIB);
    const small = file("kicsi.jpg", 2 * MIB);
    const { batches, tooLarge } = planUploadBatches([big, small]);
    expect(tooLarge).toEqual([big]);
    expect(batches).toEqual([[small]]);
  });

  it("a pontosan 10 MiB-os fájl még megy, és a semmi nem ad üres kötegek", () => {
    const edge = file("pont.jpg", DOCUMENT_UPLOAD_LIMITS.fileSizeBytes);
    expect(planUploadBatches([edge]).batches).toEqual([[edge]]);
    expect(planUploadBatches([])).toEqual({ batches: [], tooLarge: [] });
  });
});
