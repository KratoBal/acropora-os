import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  customerSearchPattern,
  findWithScanFallback,
  taxNumberSearchKey,
} from "./customers.repository.js";

// THE RAW SEARCH ESCAPES WHAT LIKE WOULD READ AS A WILDCARD. The Prisma
// `contains` path before it did not (measured on the calibration branch:
// "100% Kft" also found "1000 Kft"). What must fail: a `%` or `_` reaching LIKE unescaped (the
// search "100%" would then match every "100…"), or a backslash left alone (it
// would escape the next character instead of standing for itself).
describe("customerSearchPattern", () => {
  it("wraps the trimmed text to match anywhere", () => {
    assert.equal(customerSearchPattern("  Főv "), "%Főv%");
  });

  it("escapes the two wildcards and the escape character", () => {
    assert.equal(customerSearchPattern("100%"), "%100\\%%");
    assert.equal(customerSearchPattern("a_b"), "%a\\_b%");
    assert.equal(customerSearchPattern("a\\b"), "%a\\\\b%");
  });
});

describe("taxNumberSearchKey (acrobot 28132)", () => {
  it("drops the separators, so every typed form is the same key", () => {
    assert.deepEqual(
      ["12345678-2-42", "12345678242", " 1234 5678 2 42 ", "hu12345678"].map(
        taxNumberSearchKey,
      ),
      ["12345678242", "12345678242", "12345678242", "12345678"],
    );
  });

  it("a name or a short text is not a tax number", () => {
    assert.deepEqual(["Adapt Kft", "12", "a-1"].map(taxNumberSearchKey), [
      null,
      null,
      null,
    ]);
  });
});

// A card read on the shop's Mac comes out with `ö` for 0 and `ü` for the dash. What must fail: the read code finding nobody, or a
// name that really holds these letters being turned into something else before it was looked for as typed.
describe("findWithScanFallback", () => {
  const asked: string[] = [];
  const find = (rows: Record<string, string[]>) => async (text: string) => {
    asked.push(text);
    return rows[text] ?? [];
  };
  const number = "VEVO-20270102-101530-0A3F";

  it("finds the customer of a code read with the wrong layout", async () => {
    asked.length = 0;
    const read = "VEVOü2ö27ö1ö2ü1ö153öüöA3F";
    assert.deepEqual(
      await findWithScanFallback(read, find({ [number]: ["c1"] })),
      ["c1"],
    );
    assert.deepEqual(asked, [read, number]);
  });

  it("keeps a name that finds somebody as typed", async () => {
    asked.length = 0;
    assert.deepEqual(
      await findWithScanFallback("Kövér", find({ Kövér: ["c2"] })),
      ["c2"],
    );
    assert.deepEqual(asked, ["Kövér"]);
  });

  it("asks once when there is nothing to turn back", async () => {
    asked.length = 0;
    assert.deepEqual(await findWithScanFallback("Nagy", find({})), []);
    assert.deepEqual(asked, ["Nagy"]);
  });
});
