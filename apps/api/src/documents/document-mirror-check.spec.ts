import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  checkDocumentMirror,
  describeDocumentMirror,
  mirrorIsClean,
  type MirrorRow,
} from "./document-mirror-check.js";

function row(part: Partial<MirrorRow> = {}): MirrorRow {
  return {
    owner: "ASSET",
    id: "dok-1",
    ownerId: "eszkoz-1",
    type: "PHOTO",
    sizeBytes: 100,
    sha256: "a".repeat(64),
    storageKey: "asset/dok-1",
    ...part,
  };
}

describe("a dokumentum-tukor ellenorzese", () => {
  it("egyezo oldalakra tiszta, es tulajdonosonkent szamol", () => {
    const originals = [
      row(),
      row({ owner: "WORKSHEET", id: "lap-1", ownerId: "munkalap-1" }),
      row({
        owner: "SERVICE_JOB",
        id: "jegy-1",
        ownerId: "hibajegy-1",
        storageKey: null,
      }),
    ];
    const report = checkDocumentMirror(originals, originals, []);
    assert.ok(mirrorIsClean(report));
    assert.deepEqual(report.counts, {
      SERVICE_JOB: { original: 1, mirrored: 1 },
      WORKSHEET: { original: 1, mirrored: 1 },
      ASSET: { original: 1, mirrored: 1 },
      ORDER: { original: 0, mirrored: 0 },
    });
  });

  it("megnevezi a tukor nelkuli eredeti sort", () => {
    const report = checkDocumentMirror(
      [row(), row({ id: "dok-2" })],
      [row()],
      [],
    );
    assert.deepEqual(report.missing, [{ owner: "ASSET", id: "dok-2" }]);
    assert.equal(mirrorIsClean(report), false);
  });

  it("megnevezi az arva tukor-sort", () => {
    const report = checkDocumentMirror(
      [row()],
      [row(), row({ id: "torolt" })],
      [],
    );
    assert.deepEqual(report.orphan, [{ owner: "ASSET", id: "torolt" }]);
    assert.equal(mirrorIsClean(report), false);
  });

  /** The same id under ANOTHER owner type is not a copy of this row: it is one missing and one orphan, not a match. */
  it("a tulajdonos-fajta a kulcs resze", () => {
    const report = checkDocumentMirror(
      [row({ owner: "ASSET" })],
      [row({ owner: "WORKSHEET" })],
      [],
    );
    assert.deepEqual(report.missing, [{ owner: "ASSET", id: "dok-1" }]);
    assert.deepEqual(report.orphan, [{ owner: "WORKSHEET", id: "dok-1" }]);
  });

  it("mezonkent nevezi meg az elterest, a szoveges mezoket nem nezi", () => {
    const report = checkDocumentMirror(
      [row()],
      [
        row({
          sizeBytes: 101,
          type: "INVOICE",
          storageKey: null,
          ownerId: "masik",
        }),
      ],
      [],
    );
    assert.deepEqual(report.differing, [
      {
        owner: "ASSET",
        id: "dok-1",
        fields: ["ownerId", "type", "sizeBytes", "storageKey"],
      },
    ]);
  });

  it("a gazda nelkuli dokumentum maga is elteres", () => {
    const report = checkDocumentMirror([row()], [row()], ["arva-dok"]);
    assert.equal(mirrorIsClean(report), false);
    assert.deepEqual(report.unlinkedDocuments, ["arva-dok"]);
  });

  it("a kimenet minden tulajdonost es minden leletet felsorol, vagas nelkul", () => {
    const missing = Array.from({ length: 30 }, (_, i) => row({ id: `h-${i}` }));
    const lines = describeDocumentMirror(checkDocumentMirror(missing, [], []));
    assert.equal(lines.filter((l) => l.includes("HIANYZIK")).length, 30);
    assert.match(lines[0]!, /^SERVICE_JOB\s+eredeti: 0  tukor: 0$/);
    assert.match(lines[2]!, /^ASSET\s+eredeti: 30  tukor: 0  ELTER$/);
  });
});
