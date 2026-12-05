import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  byStatusOf,
  failedRequestsOf,
  failureCategoryOf,
  jevSupplyOf,
  latestDraftOf,
} from "./measurement-recommendation.summary.js";

/*
  THE SUMMARY'S PURE PARTS (t-20261205-ajanlas-osszesito). WHAT TURNS IT RED: a draft's words leaving in the output; a heading
  found that the parser does not see as a heading (a "Javaslatunk ..." sentence); a missing status not shown as 0; a supply row counted usable against the candidate source's rule.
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
  it("counts the rows by status, and usable by the candidate source's rule (the active filter is the SQL's, see the integration test)", () => {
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
    ];
    assert.deepEqual(jevSupplyOf(rows), {
      byStatus: { VERIFIED: 2, UNVERIFIED: 1, CONFLICT: 1 },
      usable: 2,
    });
  });
});

/*
  THE FAILED REQUESTS (t-20261205-ajanlas-bukott-keres). WHAT TURNS IT RED: a failure counted in a wrong category, an unknown or missing
  category not shown as UNKNOWN, the newest failure's time or category taken from the last day's rows (it must be the newest EVER), a count
  taken from the capped rows instead of the exact one, anything but a count, a category and a time in the output.
*/
describe("failedRequestsOf", () => {
  it("names a category the build knows, and UNKNOWN for anything else", () => {
    assert.equal(failureCategoryOf({ category: "TIMEOUT" }), "TIMEOUT");
    assert.equal(failureCategoryOf({ category: "VALAMI_MAS" }), "UNKNOWN");
    assert.equal(failureCategoryOf({}), "UNKNOWN");
    assert.equal(failureCategoryOf(null), "UNKNOWN");
    assert.equal(failureCategoryOf(["TIMEOUT"]), "UNKNOWN");
  });

  it("counts by category from the rows and keeps the exact count apart; the newest ever carries its own time and category", () => {
    const out = failedRequestsOf({
      last24hCount: 7,
      last24hRows: [
        { metadata: { category: "TIMEOUT" } },
        { metadata: { category: "TIMEOUT" } },
        { metadata: { category: "HTTP_5XX", httpStatus: 502 } },
        { metadata: null },
      ],
      newest: {
        createdAt: new Date("2026-12-05T16:00:00Z"),
        metadata: { category: "UNREACHABLE" },
      },
    });
    assert.deepEqual(out, {
      last24h: 7,
      byCategoryLast24h: { TIMEOUT: 2, HTTP_5XX: 1, UNKNOWN: 1 },
      lastFailedAt: "2026-12-05T16:00:00.000Z",
      lastFailedCategory: "UNREACHABLE",
    });
  });

  it("shows no failure at all as zero, no time and no category", () => {
    assert.deepEqual(
      failedRequestsOf({ last24hCount: 0, last24hRows: [], newest: null }),
      {
        last24h: 0,
        byCategoryLast24h: {},
        lastFailedAt: null,
        lastFailedCategory: null,
      },
    );
  });

  it("keeps the last failure older than a day: the count is 0 and the time is still there", () => {
    const out = failedRequestsOf({
      last24hCount: 0,
      last24hRows: [],
      newest: {
        createdAt: new Date("2026-12-01T08:00:00Z"),
        metadata: { category: "NOT_CONFIGURED" },
      },
    });
    assert.equal(out.last24h, 0);
    assert.equal(out.lastFailedAt, "2026-12-01T08:00:00.000Z");
    assert.equal(out.lastFailedCategory, "NOT_CONFIGURED");
  });
});
