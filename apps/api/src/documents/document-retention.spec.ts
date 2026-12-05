import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { main } from "./document-retention-dry-run.cli.js";
import {
  DATED_RETENTION_CLASSES,
  describeRetention,
  RETENTION_CLASSES,
  retentionDryRun,
  retentionVerdict,
  type RetentionRow,
} from "./document-retention.js";

/**
 * THE RETENTION DECISION AND THE DRY RUN (task t-20261204-dokumodell-leltar, plan step 3).
 *
 * What this pins: a row is named for removal only when it has a DATED class, a date that has been reached, and no hold; and
 * every other case keeps it, with a reason. The rows below are shaped like the real ones: the three original tables mirror into
 * PERMANENT, HOST_LIFETIME and not-yet-decided (null) rows, and nothing carries a dated class or a date today.
 */

const NOW = new Date("2026-12-05T08:00:00.000Z");
const PAST = new Date("2026-01-01T00:00:00.000Z");
const FUTURE = new Date("2031-01-01T00:00:00.000Z");

function row(patch: Partial<RetentionRow> = {}): RetentionRow {
  return {
    id: "doc-1",
    kind: "OTHER",
    sizeBytes: 10,
    retentionClass: null,
    retentionUntil: null,
    retentionHoldAt: null,
    retentionHoldReason: null,
    links: [{ ownerType: "ASSET", ownerId: "asset-1", role: "OTHER" }],
    ...patch,
  };
}

describe("retentionVerdict", () => {
  it("never names a PERMANENT row, even with a date in the past", () => {
    const v = retentionVerdict(
      row({ retentionClass: "PERMANENT", retentionUntil: PAST }),
      NOW,
    );
    assert.equal(v.decision, "keep-no-timer");
  });

  it("never names a HOST_LIFETIME row", () => {
    assert.equal(
      retentionVerdict(row({ retentionClass: "HOST_LIFETIME" }), NOW).decision,
      "keep-no-timer",
    );
  });

  it("keeps a row with no class: not decided is not expired", () => {
    assert.equal(retentionVerdict(row(), NOW).decision, "keep-no-class");
  });

  it("names an expired dated row, and says why", () => {
    const v = retentionVerdict(
      row({ retentionClass: "ACCOUNTING_8Y", retentionUntil: PAST }),
      NOW,
    );
    assert.equal(v.decision, "would-remove");
    assert.match(v.reason, /ACCOUNTING_8Y expired 2026-01-01/);
  });

  it("names a row whose date is exactly now", () => {
    assert.equal(
      retentionVerdict(
        row({ retentionClass: "TRANSIENT", retentionUntil: NOW }),
        NOW,
      ).decision,
      "would-remove",
    );
  });

  it("keeps a dated row whose date is still ahead", () => {
    assert.equal(
      retentionVerdict(
        row({ retentionClass: "CLAIM_5Y", retentionUntil: FUTURE }),
        NOW,
      ).decision,
      "keep-not-expired",
    );
  });

  it("keeps a dated row with no date: no date is not expired", () => {
    assert.equal(
      retentionVerdict(row({ retentionClass: "ACCOUNTING_8Y" }), NOW).decision,
      "keep-no-date",
    );
  });

  it("a hold wins over an expired dated row, and the verdict says it would have expired", () => {
    const v = retentionVerdict(
      row({
        retentionClass: "ACCOUNTING_8Y",
        retentionUntil: PAST,
        retentionHoldAt: PAST,
        retentionHoldReason: "NAV audit",
      }),
      NOW,
    );
    assert.equal(v.decision, "keep-held");
    assert.equal(v.heldButExpired, true);
    assert.match(v.reason, /NAV audit/);
  });

  it("a hold on a row that would not expire is not flagged as expired", () => {
    const v = retentionVerdict(
      row({
        retentionClass: "PERMANENT",
        retentionHoldAt: PAST,
        retentionHoldReason: "x",
      }),
      NOW,
    );
    assert.equal(v.decision, "keep-held");
    assert.equal(v.heldButExpired, false);
  });

  it("keeps a class outside the vocabulary, and names it instead of guessing", () => {
    const v = retentionVerdict(
      row({ retentionClass: "DELETE_ME", retentionUntil: PAST }),
      NOW,
    );
    assert.equal(v.decision, "keep-unknown-class");
    assert.match(v.reason, /DELETE_ME/);
  });

  /*
    THE HOST-BOUND LINKS (t-20261205-dokumodell-torlo, c2): the signed worksheet sheet and every partner-order document carry state
    their host reads, so an expired one stays while the host lives. MI PIROSÍT: if the cleanup named one; if the rule spread to the
    other worksheet roles (a generated sheet, a photo); if it won over a hold (the hold is asked first and keeps its "would have
    expired" flag); if a document with one host-bound link among several were named.
  */
  it("keeps an expired signed worksheet sheet and an expired partner-order document while their host lives", () => {
    for (const link of [
      { ownerType: "WORKSHEET", ownerId: "w1", role: "SIGNED_SHEET" },
      { ownerType: "ORDER", ownerId: "o1", role: "SIGNED_ORDER_FORM" },
      { ownerType: "ORDER", ownerId: "o1", role: "INVOICE" },
    ]) {
      const v = retentionVerdict(
        row({
          retentionClass: "ACCOUNTING_8Y",
          retentionUntil: PAST,
          links: [link],
        }),
        NOW,
      );
      assert.equal(v.decision, "keep-host-bound", link.role);
      assert.match(v.reason, new RegExp(`${link.ownerType}:${link.role}`));
    }
  });

  it("the host-bound rule is the signed sheet's only, among the worksheet roles", () => {
    const v = retentionVerdict(
      row({
        retentionClass: "TRANSIENT",
        retentionUntil: PAST,
        links: [
          { ownerType: "WORKSHEET", ownerId: "w1", role: "GENERATED_SHEET" },
        ],
      }),
      NOW,
    );
    assert.equal(v.decision, "would-remove");
  });

  it("a hold still comes first on a host-bound row, and one host-bound link among several keeps the document", () => {
    const held = retentionVerdict(
      row({
        retentionClass: "ACCOUNTING_8Y",
        retentionUntil: PAST,
        retentionHoldAt: NOW,
        retentionHoldReason: "ado-ellenorzes",
        links: [{ ownerType: "ORDER", ownerId: "o1", role: "INVOICE" }],
      }),
      NOW,
    );
    assert.equal(held.decision, "keep-held");
    assert.equal(held.heldButExpired, true);
    const mixed = retentionVerdict(
      row({
        retentionClass: "ACCOUNTING_8Y",
        retentionUntil: PAST,
        links: [
          { ownerType: "SUPPLIER", ownerId: "s1", role: "CONTRACT" },
          { ownerType: "ORDER", ownerId: "o1", role: "OTHER" },
        ],
      }),
      NOW,
    );
    assert.equal(mixed.decision, "keep-host-bound");
  });

  it("an expired supplier contract (an own document, no host state) is named", () => {
    const v = retentionVerdict(
      row({
        retentionClass: "ACCOUNTING_8Y",
        retentionUntil: PAST,
        links: [{ ownerType: "SUPPLIER", ownerId: "s1", role: "CONTRACT" }],
      }),
      NOW,
    );
    assert.equal(v.decision, "would-remove");
  });

  it("the vocabulary and the dated subset agree", () => {
    for (const c of DATED_RETENTION_CLASSES)
      assert.ok((RETENTION_CLASSES as readonly string[]).includes(c));
    assert.deepEqual(
      RETENTION_CLASSES.filter(
        (c) => !(DATED_RETENTION_CLASSES as readonly string[]).includes(c),
      ),
      ["PERMANENT", "HOST_LIFETIME"],
    );
  });
});

describe("the dry run", () => {
  // The mix the data has today: nothing carries a dated class or a date.
  const today: RetentionRow[] = [
    row({ id: "a", retentionClass: "PERMANENT" }),
    row({ id: "b", retentionClass: "HOST_LIFETIME" }),
    row({ id: "c", retentionClass: "HOST_LIFETIME" }),
    row({ id: "d", retentionClass: null }),
  ];

  it("names nothing on today's mix", () => {
    const report = retentionDryRun(today, NOW);
    assert.equal(report.total, 4);
    assert.deepEqual(report.wouldRemove, []);
    assert.deepEqual(report.byClass, {
      PERMANENT: 1,
      HOST_LIFETIME: 2,
      "(none)": 1,
    });
  });

  it("names an expired dated row among them, and leaves the rest", () => {
    const expired = row({
      id: "z",
      retentionClass: "TRANSIENT",
      retentionUntil: PAST,
      links: [
        { ownerType: "ASSET", ownerId: "asset-1", role: "OTHER" },
        { ownerType: "ASSET", ownerId: "asset-2", role: "OTHER" },
      ],
    });
    const report = retentionDryRun([...today, expired], NOW);
    assert.deepEqual(
      report.wouldRemove.map((entry) => entry.row.id),
      ["z"],
    );
    const text = describeRetention(report).join("\n");
    assert.match(text, /ELVINNE z \(10 bajt, 2 link:/);
    assert.match(text, /ASSET:asset-1:OTHER, ASSET:asset-2:OTHER/);
  });

  it("lists a held row that would have expired, and does not name it", () => {
    const held = row({
      id: "h",
      retentionClass: "ACCOUNTING_8Y",
      retentionUntil: PAST,
      retentionHoldAt: PAST,
      retentionHoldReason: "dispute",
    });
    const report = retentionDryRun([held], NOW);
    assert.deepEqual(report.wouldRemove, []);
    assert.equal(report.heldButExpired.length, 1);
    assert.match(describeRetention(report).join("\n"), /VISSZATARTVA h/);
  });

  it("never prints a file name", () => {
    const text = describeRetention(
      retentionDryRun(
        [
          row({
            id: "q",
            retentionClass: "TRANSIENT",
            retentionUntil: PAST,
          }),
        ],
        NOW,
      ),
    ).join("\n");
    assert.doesNotMatch(text, /fileName/);
  });
});

describe("the dry run command", () => {
  const collect = () => {
    let text = "";
    return { sink: (t: string) => (text += t), text: () => text };
  };

  it("exits 0 and says it removes nothing, on today's mix", async () => {
    const out = collect();
    const code = await main([], out.sink, {
      fetchRows: async () => [
        row({ retentionClass: "PERMANENT" }),
        row({ id: "x", retentionClass: null }),
      ],
      now: () => NOW,
    });
    assert.equal(code, 0);
    assert.match(out.text(), /semmit nem vinne el/);
    assert.match(out.text(), /ez a parancs nem torol/);
  });

  it("exits 1 and lists the row when one would be removed", async () => {
    const out = collect();
    const code = await main([], out.sink, {
      fetchRows: async () => [
        row({ id: "old", retentionClass: "CLAIM_5Y", retentionUntil: PAST }),
      ],
      now: () => NOW,
    });
    assert.equal(code, 1);
    assert.match(out.text(), /ELVINNE old/);
    assert.match(out.text(), /semmi nem torlodott/);
  });

  it("exits 2 when the reading fails, not 0", async () => {
    const out = collect();
    const code = await main([], out.sink, {
      fetchRows: async () => {
        throw new Error("down");
      },
    });
    assert.equal(code, 2);
    assert.equal(out.text(), "");
  });
});
