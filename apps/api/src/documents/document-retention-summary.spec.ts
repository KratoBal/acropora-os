import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AttachmentCandidate } from "./attachment-retention.js";
import type { RetentionRow } from "./document-retention.js";
import { DocumentRetentionSummaryController } from "./document-retention-summary.controller.js";
import { retentionSummary } from "./document-retention-summary.js";

/**
 * THE RETENTION SUMMARY (task t-20261205-dokumodell-torlo; acrobot 66450). MI PIROSÍT: a class or a source counted wrong; the expiry
 * range of what would go taken from rows that stay; a sample carrying a file name, or more than ten; a held, host-bound or
 * not-yet-expired row among what would go; a looked-up id not saying its decision; a partner-bound administrator getting the summary.
 */
const NOW = new Date("2026-12-05T12:00:00.000Z");
const PAST = new Date("2026-01-01T00:00:00.000Z");
const LATER_PAST = new Date("2026-06-01T00:00:00.000Z");
const FUTURE = new Date("2034-12-05T00:00:00.000Z");

const row = (over: Partial<RetentionRow> & { id: string }): RetentionRow => ({
  kind: "OTHER",
  sizeBytes: 10,
  retentionClass: null,
  retentionUntil: null,
  retentionHoldAt: null,
  retentionHoldReason: null,
  links: [{ ownerType: "SUPPLIER", ownerId: "s1", role: "CONTRACT" }],
  ...over,
});

const rows: RetentionRow[] = [
  row({ id: "perm", retentionClass: "PERMANENT", sizeBytes: 100 }),
  row({ id: "life", retentionClass: "HOST_LIFETIME", sizeBytes: 50 }),
  row({
    id: "c-old",
    retentionClass: "ACCOUNTING_8Y",
    retentionUntil: PAST,
    sizeBytes: 7,
  }),
  row({
    id: "c-later",
    retentionClass: "ACCOUNTING_8Y",
    retentionUntil: LATER_PAST,
    sizeBytes: 3,
  }),
  row({
    id: "c-future",
    retentionClass: "ACCOUNTING_8Y",
    retentionUntil: FUTURE,
    sizeBytes: 1000,
  }),
  row({
    id: "sheet",
    retentionClass: "ACCOUNTING_8Y",
    retentionUntil: PAST,
    links: [{ ownerType: "WORKSHEET", ownerId: "w1", role: "SIGNED_SHEET" }],
  }),
  row({
    id: "held",
    retentionClass: "TRANSIENT",
    retentionUntil: PAST,
    retentionHoldAt: NOW,
    retentionHoldReason: "ado",
  }),
];

const attachments: AttachmentCandidate[] = [
  {
    source: "draft",
    id: "d1",
    sizeBytes: 5,
    since: new Date("2026-08-01T00:00:00.000Z"),
  },
  {
    source: "chat",
    id: "m1",
    sizeBytes: 9,
    since: new Date("2026-01-10T00:00:00.000Z"),
  },
];

describe("retentionSummary", () => {
  const summary = retentionSummary(rows, attachments, NOW, [
    "c-future",
    "sheet",
    "nope",
  ]);

  it("counts every row per class, and only the expired, unheld, unbound ones as going", () => {
    assert.equal(summary.removesNothing, true);
    assert.equal(summary.documents.total, 7);
    assert.deepEqual(summary.documents.byClass.ACCOUNTING_8Y, {
      count: 4,
      bytes: 1020,
    });
    assert.deepEqual(summary.documents.wouldRemove.byClass, {
      ACCOUNTING_8Y: {
        count: 2,
        bytes: 10,
        earliestExpiry: PAST.toISOString(),
        latestExpiry: LATER_PAST.toISOString(),
      },
    });
    assert.equal(summary.documents.wouldRemove.count, 2);
    assert.equal(summary.documents.byDecision["keep-host-bound"], 1);
    assert.equal(summary.documents.byDecision["keep-held"], 1);
    assert.equal(summary.documents.heldButExpired, 1);
  });

  it("dates the attachments from their clock plus their days", () => {
    assert.deepEqual(summary.attachments.draft, {
      count: 1,
      bytes: 5,
      earliestExpiry: "2026-10-30T00:00:00.000Z",
      latestExpiry: "2026-10-30T00:00:00.000Z",
      days: 90,
    });
    assert.equal(
      summary.attachments.chat.earliestExpiry,
      "2026-07-09T00:00:00.000Z",
    );
  });

  it("samples by id, never a file name, at most ten", () => {
    assert.deepEqual(
      summary.samples.map((s) => `${s.source}:${s.id}`),
      ["document:c-old", "document:c-later", "draft:d1", "chat:m1"],
    );
    assert.ok(!JSON.stringify(summary).includes("fileName"));
    const many = retentionSummary(
      Array.from({ length: 15 }, (_, i) =>
        row({
          id: `x${i}`,
          retentionClass: "TRANSIENT",
          retentionUntil: PAST,
        }),
      ),
      [],
      NOW,
    );
    assert.equal(many.samples.length, 10);
    assert.equal(many.documents.wouldRemove.count, 15);
  });

  it("looks up an id: its decision and reason, or that it is not there", () => {
    assert.deepEqual(
      summary.lookup.map((l) => [l.id, l.found, l.decision]),
      [
        ["c-future", true, "keep-not-expired"],
        ["sheet", true, "keep-host-bound"],
        ["nope", false, null],
      ],
    );
    assert.equal(summary.lookup[0]!.retentionUntil, FUTURE.toISOString());
  });
});

describe("DocumentRetentionSummaryController", () => {
  it("refuses an administrator bound to a partner or a supplier, before reading anything", async () => {
    const controller = new DocumentRetentionSummaryController();
    for (const binding of [{ customerId: "c1" }, { supplierId: "s1" }])
      await assert.rejects(
        controller.dryRun({ id: "u", role: "ADMIN", ...binding } as never),
        (error: Error & { getStatus?: () => number }) =>
          error.getStatus?.() === 403,
      );
  });
});
