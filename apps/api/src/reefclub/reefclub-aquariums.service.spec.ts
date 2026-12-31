import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException, ConflictException } from "@nestjs/common";

import { ReefClubAquariumsService } from "./reefclub-aquariums.service.js";

/*
  The clock check of a manual measurement. The database fake already holds an occasion at any moment, so a time that passes the
  check ends in the conflict right after it, and nothing is written.
*/
const service = new ReefClubAquariumsService({
  aquariumMeasurement: { findFirst: async () => ({ id: "m-1" }) },
} as never);
const record = (aheadMs: number) =>
  service.createMeasurement(
    "account-1",
    { aquariumId: "aq-1" } as never,
    {
      measuredAt: new Date(Date.now() + aheadMs).toISOString(),
      values: [{ parameterCode: "PO4", value: 0.1 }],
    } as never,
  );

describe("a ReefClub mérés ideje", () => {
  it("5 percen belüli sietés belefér", async () => {
    await assert.rejects(record(4 * 60_000), ConflictException);
  });

  it("ennél későbbi időpontot elutasít", async () => {
    await assert.rejects(record(6 * 60_000), BadRequestException);
  });
});
