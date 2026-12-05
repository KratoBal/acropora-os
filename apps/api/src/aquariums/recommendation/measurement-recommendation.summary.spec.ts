import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  byStatusOf,
  jevSupplyOf,
  latestDraftOf,
} from "./measurement-recommendation.summary.js";

/*
  THE SUMMARY'S PURE PARTS (t-20261205-ajanlas-osszesito). WHAT TURNS IT RED: a draft's words leaving in the output; a heading
  found that the parser does not see as a heading (a "Javaslatunk ..." sentence); a missing status not shown as 0; an inactive
  product counted in the JEV supply; a supply row counted usable against the candidate source's rule.
*/
describe("latestDraftOf", () => {
  const row = {
    id: "r1",
    status: "DRAFT" as const,
    aiModel: "gpt-5.1",
    aiRequestedAt: new Date("2026-12-05T10:00:00Z"),
    candidates: [{ productId: "a" }, { productId: "b" }],
    aiDraft:
      "Vélemény: a KH alacsony.\n\nJavaslat:\n- emeld lassan\n\nAjánlott termékek:\n- {{termek:a}}",
  };

  it("gives the shape of the draft, never its words", () => {
    const draft = latestDraftOf(row);
    assert.deepEqual(draft, {
      id: "r1",
      status: "DRAFT",
      aiModel: "gpt-5.1",
      aiRequestedAt: "2026-12-05T10:00:00.000Z",
      candidateCount: 2,
      draftLength: row.aiDraft.length,
      headings: ["Vélemény", "Javaslat", "Ajánlott termékek"],
    });
    assert.ok(!JSON.stringify(draft).includes("alacsony"));
  });

  it("finds only real headings: a sentence that starts like one is not", () => {
    assert.deepEqual(
      latestDraftOf({
        ...row,
        aiDraft: "Vélemény: rendben.\nJavaslatunk szerint várj egy hetet.",
      }).headings,
      ["Vélemény"],
    );
  });

  it("an empty or non-list candidate value counts as none, a missing draft as length 0", () => {
    const bare = latestDraftOf({ ...row, candidates: {}, aiDraft: null });
    assert.equal(bare.candidateCount, 0);
    assert.equal(bare.draftLength, 0);
    assert.deepEqual(bare.headings, []);
  });
});

describe("byStatusOf", () => {
  it("shows every status, a missing one as 0", () => {
    assert.deepEqual(byStatusOf([{ status: "APPROVED", count: 3 }]), {
      DRAFT: 0,
      APPROVED: 3,
    });
  });
});

describe("jevSupplyOf", () => {
  it("counts the active products only, and usable by the candidate source's rule", () => {
    const rows = [
      {
        productId: "v",
        status: "VERIFIED",
        value: "KH:EMEL",
        currentValue: null,
        sourceRef: null,
      },
      {
        productId: "v0",
        status: "VERIFIED",
        value: null,
        currentValue: "x",
        sourceRef: null,
      },
      {
        productId: "u",
        status: "UNVERIFIED",
        value: null,
        currentValue: "KH:EMEL",
        sourceRef: null,
      },
      {
        productId: "c",
        status: "CONFLICT",
        value: "x",
        currentValue: "y",
        sourceRef: null,
      },
      {
        productId: "off",
        status: "VERIFIED",
        value: "KH:EMEL",
        currentValue: null,
        sourceRef: null,
      },
    ];
    assert.deepEqual(jevSupplyOf(rows, new Set(["v", "v0", "u", "c"])), {
      byStatus: { VERIFIED: 2, UNVERIFIED: 1, CONFLICT: 1 },
      usable: 2,
    });
  });
});
