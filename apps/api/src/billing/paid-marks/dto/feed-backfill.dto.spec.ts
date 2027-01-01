import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { FeedBackfillDto, FeedBackfillQueryDto } from "./feed-backfill.dto.js";

describe("the year of the feed backfill", () => {
  it("comes from the address as a number, and may be left out", async () => {
    const query = plainToInstance(FeedBackfillQueryDto, { year: "2026" });
    assert.equal((await validate(query)).length, 0);
    assert.equal(query.year, 2026);
    const none = plainToInstance(FeedBackfillQueryDto, {});
    assert.equal((await validate(none)).length, 0);
    assert.equal(none.year, undefined);
  });

  it("refuses what is not a year", async () => {
    for (const year of ["", "abc", "20", "2026.5", "99999"])
      assert.ok(
        (await validate(plainToInstance(FeedBackfillQueryDto, { year })))
          .length > 0,
        `accepted: ${year}`,
      );
    for (const year of ["2026", 20, 2026.5, 99999])
      assert.ok(
        (
          await validate(
            plainToInstance(FeedBackfillDto, { apply: false, year }),
          )
        ).length > 0,
        `accepted: ${String(year)}`,
      );
    assert.equal(
      (
        await validate(
          plainToInstance(FeedBackfillDto, { apply: false, year: 2026 }),
        )
      ).length,
      0,
    );
  });
});
