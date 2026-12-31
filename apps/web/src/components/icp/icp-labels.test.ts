import { describe, expect, it } from "vitest";
import {
  ICP_READ_FAILURE_MESSAGES,
  type IcpReportListItem,
} from "@acropora/types";

import {
  icpDay,
  icpLimits,
  icpNumber,
  icpStatusDetail,
  laboratoryName,
} from "./icp-labels";

/** WHAT TURNS THIS RED: a decimal point instead of the comma, a limit line that invents a part the laboratory did not print, a failure shown without its reason, a raw ISO day in the list. */
const item = (extra: Partial<IcpReportListItem>): IcpReportListItem => ({
  documentId: "d1",
  documentName: "icp.pdf",
  uploadedAt: "2026-12-11T10:00:00.000Z",
  aquariumId: "a1",
  aquariumName: "Teszt akvárium",
  customerName: null,
  reefClubShared: false,
  status: "READ",
  reasonCode: null,
  reportId: "r1",
  laboratoryCode: "FAUNAMARIN",
  reportNumber: "90001",
  sampleNumber: null,
  sampledAt: "2026-11-02",
  kind: "INORGANIC",
  ...extra,
});

describe("ICP címkék", () => {
  it("a számok magyar tizedesvesszővel, a hiány gondolatjellel", () => {
    expect(icpNumber(7.41)).toBe("7,41");
    expect(icpNumber(1296)).toBe("1296");
    expect(icpNumber(null)).toBe("–");
  });

  it("a határok csak a labor által megadott részeket írják", () => {
    expect(icpLimits({ minimum: 1200, target: 1350, maximum: 1450 })).toBe(
      "1200 – 1450 (cél: 1350)",
    );
    expect(icpLimits({ minimum: 1, target: null, maximum: 10 })).toBe("1 – 10");
    expect(icpLimits({ minimum: null, target: null, maximum: 1.9 })).toBe(
      "max. 1,9",
    );
    expect(icpLimits({ minimum: 5, target: null, maximum: null })).toBe(
      "min. 5",
    );
    expect(icpLimits({ minimum: null, target: null, maximum: null })).toBe("–");
  });

  it("a nem kiolvasott sor az okát mondja, az ütközés és a kiváltás is magyarázatot kap, a kiolvasott nem", () => {
    expect(
      icpStatusDetail(
        item({ status: "UNREADABLE", reasonCode: "UNKNOWN_LAB" }),
      ),
    ).toBe(ICP_READ_FAILURE_MESSAGES.UNKNOWN_LAB);
    expect(icpStatusDetail(item({ status: "CONFLICT" }))).toMatch(/másik/);
    expect(icpStatusDetail(item({ status: "SUPERSEDED" }))).toMatch(/újabb/);
    expect(icpStatusDetail(item({ status: "READ" }))).toBeNull();
  });

  it("a nap a lista magyar alakjában áll, a labor neve kiírva", () => {
    expect(icpDay("2026-11-02")).toBe("2026. 11. 02.");
    expect(icpDay(null)).toBe("–");
    expect(laboratoryName("FAUNAMARIN")).toBe("Fauna Marin");
    expect(laboratoryName("MAS")).toBe("MAS");
    expect(laboratoryName(null)).toBe("");
  });
});
