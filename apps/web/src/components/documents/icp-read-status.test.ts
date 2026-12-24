import { describe, expect, it } from "vitest";

import {
  ICP_READ_FAILURES,
  ICP_READ_FAILURE_MESSAGES,
  type AquariumDocumentSummary,
  type IcpDocumentReadSummary,
} from "@acropora/types";

import { icpReadLine } from "./icp-read-status";

/**
 * WHAT TURNS THIS RED: a failed reading showing as nothing (the document kept but no line), a failure without its reason, the retry
 * offered where the same bytes can only conflict again, a non-ICP document or an image getting a status, and a failure code
 * without a Hungarian sentence (the closed list in `@acropora/types` is the surface's vocabulary).
 */
const base: AquariumDocumentSummary = {
  id: "d1",
  role: "ICP_RESULT",
  fileName: "icp.pdf",
  contentType: "application/pdf",
  sizeBytes: 10,
  sha256: "a".repeat(64),
  caption: null,
  createdAt: "2026-12-11T10:00:00.000Z",
};
const withRead = (icpRead: IcpDocumentReadSummary | null) => ({
  ...base,
  icpRead,
});

describe("icpReadLine", () => {
  it("an unreadable document says so, gives the reason and offers the retry", () => {
    const line = icpReadLine(
      withRead({
        status: "UNREADABLE",
        reasonCode: "UNKNOWN_LAB",
        report: null,
      }),
    );
    expect(line?.tone).toBe("warning");
    expect(line?.headline).toBe("Az értékek nem olvashatók ki.");
    expect(line?.detail).toBe(ICP_READ_FAILURE_MESSAGES.UNKNOWN_LAB);
    expect(line?.retry).toBe(true);
  });

  it("a missing sampling day is asked for, not reported as a failure", () => {
    const line = icpReadLine(
      withRead({
        status: "UNREADABLE",
        reasonCode: "SAMPLING_DATE_NEEDED",
        report: null,
      }),
    );
    expect(line?.tone).toBe("neutral");
    expect(line?.headline).toBe("Add meg a mintavétel napját");
    expect(line?.needsSamplingDay).toBe(true);
  });

  it("a read document shows the report it produced and no retry", () => {
    const line = icpReadLine(
      withRead({
        status: "READ",
        reasonCode: null,
        report: {
          laboratoryCode: "FAUNAMARIN",
          reportNumber: "341777",
          sampleNumber: "21600777",
          sampledAt: "2026-11-02",
        },
      }),
    );
    expect(line?.tone).toBe("ok");
    expect(line?.detail ?? "").toMatch(/341777.*2026\. 11\. 02\./);
    expect(line?.retry).toBe(false);
  });

  it("a conflict is explained and never offers the same bytes again; a superseded one offers the re-read (its newer document may be gone)", () => {
    const conflict = icpReadLine(
      withRead({ status: "CONFLICT", reasonCode: null, report: null }),
    );
    expect(conflict?.retry).toBe(false);
    expect((conflict?.detail ?? "").length).toBeGreaterThan(20);
    const superseded = icpReadLine(
      withRead({ status: "SUPERSEDED", reasonCode: null, report: null }),
    );
    expect(superseded?.retry).toBe(true);
    expect(superseded?.detail).toMatch(/Újra/);
  });

  it("a document never read (null) offers the first reading; a list without the field says nothing", () => {
    expect(icpReadLine(withRead(null))?.retry).toBe(true);
    expect(icpReadLine(base)).toBe(null);
  });

  it("only an ICP_RESULT PDF has a line", () => {
    const read: IcpDocumentReadSummary = {
      status: "UNREADABLE",
      reasonCode: "TIMEOUT",
      report: null,
    };
    expect(icpReadLine({ ...withRead(read), role: "LOG" })).toBeNull();
    expect(
      icpReadLine({ ...withRead(read), contentType: "image/png" }),
    ).toBeNull();
  });

  it("every failure code of the closed list has a Hungarian sentence and is shown as the reason", () => {
    for (const code of ICP_READ_FAILURES) {
      expect(ICP_READ_FAILURE_MESSAGES[code].length, code).toBeGreaterThan(10);
      expect(
        icpReadLine(
          withRead({ status: "UNREADABLE", reasonCode: code, report: null }),
        )?.detail,
      ).toBe(ICP_READ_FAILURE_MESSAGES[code]);
    }
  });
});
