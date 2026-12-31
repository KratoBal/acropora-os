import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PosSaleLineSyncStatus } from "@acropora/types";

import {
  outboxRowState,
  posLineSyncStates,
  type PosSyncLine,
} from "./pos-line-sync.rules.js";

const line = (
  id: string,
  variantId: string | null,
  over: Partial<PosSyncLine> = {},
): PosSyncLine => ({
  id,
  variantId,
  syncStatus: "PENDING",
  unasMastered: false,
  stock: [],
  ...over,
});

const states = (
  lines: PosSyncLine[],
  rows: [string, PosSaleLineSyncStatus][] = [],
  olderThanOutbox = false,
) =>
  Object.fromEntries(
    posLineSyncStates(lines, new Map(rows), { olderThanOutbox }),
  );

describe("a pénztári tétel szinkronállapota", () => {
  it("reads an outbox row: sent, waiting (also while it is retried), dead, and a package the old shop counts itself", () => {
    const of = (
      status: Parameters<typeof outboxRowState>[0]["status"],
      resolutionNote: string | null = null,
    ) => outboxRowState({ status, resolutionNote });
    assert.deepEqual(
      [
        of("SUCCEEDED"),
        of("PENDING"),
        of("PROCESSING"),
        of("FAILED"),
        of("DEAD_LETTER"),
        of("SUCCEEDED", "package_product_not_stock_managed"),
      ],
      ["OK", "PENDING", "PENDING", "PENDING", "FAILED", "NOT_APPLICABLE"],
    );
  });

  it("does not read a row closed without a call as sent", () => {
    const closed = (resolutionNote: string) =>
      outboxRowState({ status: "SUCCEEDED", resolutionNote });
    assert.deepEqual(
      [
        closed("package_product_not_stock_managed:product_sync"),
        closed("package_product_not_stock_managed:migration_20260731110000"),
        closed("unas_variant_mapping_retired:product_sync"),
        closed("a_closing_added_later"),
        closed("manual_retry"),
        closed("manual_retry_by:user-1"),
      ],
      ["NOT_APPLICABLE", "NOT_APPLICABLE", "UNKNOWN", "UNKNOWN", "OK", "OK"],
    );
  });

  it("says nothing to send only for a product the old shop does not own, and for a typed-in line", () => {
    assert.deepEqual(states([line("taken-over", "a"), line("typed", null)]), {
      "taken-over": "NOT_APPLICABLE",
      typed: "NOT_APPLICABLE",
    });
  });

  it("does not claim nothing to send when the row should be there and is not", () => {
    assert.deepEqual(states([line("unas", "u", { unasMastered: true })]), {
      unas: "UNKNOWN",
    });
  });

  it("does not claim nothing to send for a sale older than the outbox, except for a typed-in line", () => {
    assert.deepEqual(
      states([line("old", "a"), line("typed", null)], [], true),
      { old: "UNKNOWN", typed: "NOT_APPLICABLE" },
    );
  });

  it("keeps what a line stored before the outbox says", () => {
    assert.deepEqual(
      states(
        [
          line("sent", "a", { syncStatus: "OK" }),
          line("failed", "b", { syncStatus: "FAILED" }),
        ],
        [],
        true,
      ),
      { sent: "OK", failed: "FAILED" },
    );
  });

  it("takes the worst of a package's components, and a component without a row counts by its own owner", () => {
    const bundle = (unasMastered: boolean) =>
      line("bundle", "k", {
        stock: [
          { variantId: "a", unasMastered: true },
          { variantId: "b", unasMastered },
        ],
      });
    assert.deepEqual(
      [
        states(
          [bundle(true)],
          [
            ["a", "OK"],
            ["b", "FAILED"],
          ],
        ),
        // the second component was taken over: only the first had a number to send
        states([bundle(false)], [["a", "OK"]]),
        states([bundle(true)], [["a", "OK"]]),
      ],
      [{ bundle: "FAILED" }, { bundle: "OK" }, { bundle: "UNKNOWN" }],
    );
  });

  it("gives a package line of a sale without a stock record the rows no other line claims", () => {
    assert.deepEqual(
      states(
        [line("plain", "a"), line("bundle", "k")],
        [
          ["a", "OK"],
          ["part", "PENDING"],
        ],
      ),
      { plain: "OK", bundle: "PENDING" },
    );
  });
});
