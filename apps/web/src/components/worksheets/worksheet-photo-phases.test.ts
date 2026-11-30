import { describe, expect, it } from "vitest";
import type { WorksheetDocumentSummary } from "@acropora/types";

import { attachmentPhaseGroups } from "./worksheet-photo-phases";

/*
  A CSATOLMÁNYOK FÁZIS SZERINT (593d8014). MI PIROSÍT: ha egy fázis nélküli lap galériája címet kapna (a régi lapok kinézete változna); ha a
  fázisok nem a munka sorrendjében jönnének, vagy a fázis nélküli csatolmány elveszne a fázisos lapon.
*/
function doc(
  id: string,
  phase?: WorksheetDocumentSummary["phase"],
): WorksheetDocumentSummary {
  return {
    id,
    type: "PHOTO",
    fileName: `${id}.jpg`,
    contentType: "image/jpeg",
    sizeBytes: 1,
    sha256: "a".repeat(64),
    caption: null,
    ...(phase === undefined ? {} : { phase }),
    createdAt: "2026-11-30T20:00:00.000Z",
  };
}

describe("attachmentPhaseGroups", () => {
  it("fázis nélkül egy csoport, cím nélkül", () => {
    const items = [doc("a"), doc("b", null)];
    expect(attachmentPhaseGroups(items)).toEqual([{ title: null, items }]);
  });

  it("fázisosan a munka sorrendjében, az Egyéb a végén", () => {
    const groups = attachmentPhaseGroups([
      doc("u", "AFTER"),
      doc("x"),
      doc("e", "BEFORE"),
      doc("c", "REPLACED_PARTS"),
    ]);
    expect(groups.map((g) => [g.title, g.items.map((i) => i.id)])).toEqual([
      ["Előtte", ["e"]],
      ["Cserélt alkatrészek", ["c"]],
      ["Utána", ["u"]],
      ["Egyéb", ["x"]],
    ]);
  });
});
