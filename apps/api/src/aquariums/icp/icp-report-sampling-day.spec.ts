import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MODERNREEF_ICP_LINES } from "../../testing/modernreef-icp-lines.fixture.js";
import type { IcpReportRepository } from "./icp-report.repository.js";
import { IcpReportService } from "./icp-report.service.js";

/*
  THE SAMPLING DAY OF A REPORT THAT PRINTS NONE, from the service to the saved row (card d9f9761f). MI PIROSÍT: ha a megadott nap nem ér
  el az olvasóig; ha újraolvasáskor a tárolt nap nem jön vissza (a jelentés újra napot kér); ha a frissen megadott nap helyett a tárolt
  nyer.
*/
function setup(stored?: string) {
  const saved: string[] = [];
  const failures: string[] = [];
  const service = new IcpReportService({
    sampledAtOf: async () => stored,
    persistRead: async (input: { report: { sampledAt: string } }) => {
      saved.push(input.report.sampledAt);
    },
    recordFailure: async (
      _aquariumId: string,
      _documentId: string,
      failure: string,
    ) => {
      failures.push(failure);
    },
    summaries: async () => new Map(),
  } as unknown as IcpReportRepository);
  const read = (sampledAt?: string) =>
    service.readDocument("a1", "d1", new Uint8Array(), {
      lines: async () => [...MODERNREEF_ICP_LINES],
      now: new Date("2026-12-11T10:00:00Z"),
      ...(sampledAt ? { sampledAt } : {}),
    });
  return { read, saved, failures };
}

describe("the sampling day of a report that prints none", () => {
  it("is the given one", async () => {
    const { read, saved } = setup();
    await read("2026-11-02");
    assert.deepEqual(saved, ["2026-11-02"]);
  });

  it("comes back from the document's own report when it is read again", async () => {
    const { read, saved, failures } = setup("2026-11-02");
    await read();
    assert.deepEqual([saved, failures], [["2026-11-02"], []]);
  });

  it("is the newly given one over the stored one", async () => {
    const { read, saved } = setup("2026-11-02");
    await read("2026-11-05");
    assert.deepEqual(saved, ["2026-11-05"]);
  });

  it("is asked for when there is neither", async () => {
    const { read, saved, failures } = setup();
    await read();
    assert.deepEqual([saved, failures], [[], ["SAMPLING_DATE_NEEDED"]]);
  });
});
