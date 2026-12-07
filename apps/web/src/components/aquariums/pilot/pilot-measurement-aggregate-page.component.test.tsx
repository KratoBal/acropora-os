import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  AquariumMeasurementAggregate,
  AquariumMeasurementAggregateReady,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PilotMeasurementAggregatePage } from "./pilot-measurement-aggregate-page";
import {
  AGGREGATE_PARAMETERS,
  aggregateQuery,
  aggregateSetting,
  shownTarget,
  withEmptyBins,
} from "./measurement-aggregate-settings";

// The page's imports reach the Inter font loader, which only runs inside Next.
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const api = vi.hoisted(() => ({ measurementAggregate: vi.fn() }));
const auth = vi.hoisted(() => ({ session: null as Session | null }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session }),
}));
vi.mock("@/lib/api/aquariums", () => ({ aquariumsApi: api }));

const sessionOf = (role: Session["user"]["role"]): Session => ({
  id: "session-1",
  token: "token-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "user-1",
    email: "admin@acropora.local",
    displayName: "Admin",
    role,
    customerId: null,
    supplierId: null,
  },
});

const ready = (
  over: Partial<AquariumMeasurementAggregateReady> = {},
): AquariumMeasurementAggregateReady => ({
  available: true,
  parameter: "KALCIUM",
  unit: "mg/l",
  waterType: "TENGERI",
  source: "SHOP",
  sources: { SHOP: 41, MANUAL: 0 },
  windowMonths: 12,
  plausibleRange: { min: 100, max: 800 },
  akvarium: 41,
  kiszurtHihetoTartomanyonKivul: "<5",
  percentiles: { p10: 360, p25: 390, p50: 420, p75: 440, p90: 470 },
  target: {
    min: 380,
    max: 450,
    belowPercent: 17,
    inPercent: 66,
    abovePercent: 17,
    onBinEdges: true,
  },
  binWidth: 10,
  bins: [
    { from: 360, to: 370, akvarium: "<5" },
    { from: 380, to: 390, akvarium: 12 },
    { from: 440, to: 450, akvarium: 9 },
  ],
  ...over,
});

beforeEach(() => {
  api.measurementAggregate.mockReset();
  auth.session = sessionOf("OWNER");
});

/*
  WHAT TURNS THIS RED: the page reachable without settings.manage; the under-30 answer shown as anything but a sentence; a masked cell drawn as
  a number; a target band for phosphate (acrobot 68534), or any band the approval register does not hold; a query the route would refuse
  (a parameter without its plausible range, a bin width the band's ends do not fall on).
*/
describe("water-measurement aggregate view", () => {
  it("asks for nothing and says so without settings.manage", () => {
    auth.session = sessionOf("MANAGER");
    render(<PilotMeasurementAggregatePage />);
    expect(
      screen.getByText("Nincs hozzáférésed a vízmérések összesítéséhez"),
    ).toBeTruthy();
    expect(api.measurementAggregate).not.toHaveBeenCalled();
  });

  it("under 30 aquariums: one sentence, no number", async () => {
    const answer: AquariumMeasurementAggregate = {
      available: false,
      reason: "too_few_aquariums",
      minimumAquariums: 30,
    };
    api.measurementAggregate.mockResolvedValue(answer);
    const { container } = render(<PilotMeasurementAggregatePage />);
    await screen.findByText("Kevés akvárium");
    expect(
      screen.getByText(
        /30-nál kevesebb akvárium mérése van, ezért nem mutatunk számot/,
      ),
    ).toBeTruthy();
    expect(container.querySelector("table")).toBeNull();
  });

  it("shows the counts, the masked cell as text, and the approved band for calcium", async () => {
    api.measurementAggregate.mockResolvedValue(ready());
    render(<PilotMeasurementAggregatePage />);
    await screen.findByText("Darabszámok sávonként");
    expect(screen.getAllByText("41").length).toBeGreaterThan(0);
    expect(screen.getByText("<5")).toBeTruthy();
    expect(screen.getByText(/A jóváhagyott sávhoz mérve/)).toBeTruthy();
    expect(screen.getByText("66%")).toBeTruthy();
  });

  it("never shows a target band for phosphate, even when the answer carries one", async () => {
    api.measurementAggregate.mockResolvedValue(
      ready({
        parameter: "FOSZFAT",
        plausibleRange: { min: 0, max: 5 },
        binWidth: 0.02,
        percentiles: { p10: 0.02, p25: 0.04, p50: 0.06, p75: 0.1, p90: 0.16 },
        target: {
          min: 0,
          max: 0.1,
          belowPercent: 0,
          inPercent: 70,
          abovePercent: 30,
          onBinEdges: true,
        },
        bins: [
          { from: 0, to: 0.02, akvarium: 6 },
          { from: 0.1, to: 0.12, akvarium: 7 },
        ],
      }),
    );
    const { container } = render(<PilotMeasurementAggregatePage />);
    fireEvent.change(screen.getByLabelText("Paraméter"), {
      target: { value: "FOSZFAT" },
    });
    await screen.findByText(/nincs jóváhagyott vevői sáv/);
    expect(screen.queryByText(/A jóváhagyott sávhoz mérve/)).toBeNull();
    expect(screen.queryByText("70%")).toBeNull();
    expect(container.textContent).not.toContain("0,1 mg/l)");
  });

  it("asks the route again when the parameter or the source changes", async () => {
    api.measurementAggregate.mockResolvedValue(ready());
    render(<PilotMeasurementAggregatePage />);
    await waitFor(() =>
      expect(api.measurementAggregate).toHaveBeenCalledTimes(1),
    );
    fireEvent.change(screen.getByLabelText("Ki mérte"), {
      target: { value: "MANUAL" },
    });
    await waitFor(() =>
      expect(api.measurementAggregate).toHaveBeenCalledTimes(2),
    );
    const query = api.measurementAggregate.mock.calls.at(
      -1,
    )?.[1] as URLSearchParams;
    expect(query.get("source")).toBe("MANUAL");
    expect(query.get("parameter")).toBe("KALCIUM");
  });
});

describe("the settings the view sends", () => {
  it("every parameter but calcium carries its plausible range (the route answers 400 without it)", () => {
    for (const setting of AGGREGATE_PARAMETERS) {
      const query = aggregateQuery(setting, "SHOP");
      if (setting.code === "KALCIUM") expect(query.has("min")).toBe(false);
      else {
        expect(Number(query.get("min"))).toBeLessThan(Number(query.get("max")));
      }
      expect(query.get("waterType")).toBe("TENGERI");
    }
  });

  it("each approved band's ends fall on column edges", () => {
    const bands: Record<string, [number, number]> = {
      KALCIUM: [380, 450],
      MAGNEZIUM: [1250, 1350],
      KH: [7, 9],
      NITRAT: [0, 10],
    };
    for (const [code, [min, max]] of Object.entries(bands)) {
      const width = aggregateSetting(code).binWidth;
      for (const end of [min, max]) {
        const steps = end / width;
        expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-9);
      }
    }
  });

  it("a band the approval register does not hold is not shown, nor one that differs from it", () => {
    expect(shownTarget(ready())).not.toBeNull();
    expect(
      shownTarget(ready({ target: { ...ready().target!, min: 370 } })),
    ).toBeNull();
    expect(shownTarget(ready({ parameter: "FOSZFAT" }))).toBeNull();
    expect(shownTarget(ready({ waterType: "EDESVIZI" }))).toBeNull();
  });
});

describe("the gaps between the bins (barracuda 68544)", () => {
  it("fills every missing step between the lowest and the highest closed bin with 0, and keeps the open ends and the masked cells", () => {
    const bins = withEmptyBins(
      [
        { from: null, to: 330, akvarium: "<5" },
        { from: 330, to: 340, akvarium: 5 },
        { from: 360, to: 370, akvarium: "<5" },
        { from: 380, to: 390, akvarium: 7 },
        { from: 470, to: null, akvarium: 6 },
      ],
      10,
    );
    expect(bins.map((bin) => [bin.from, bin.to, bin.akvarium])).toEqual([
      [null, 330, "<5"],
      [330, 340, 5],
      [340, 350, 0],
      [350, 360, 0],
      [360, 370, "<5"],
      [370, 380, 0],
      [380, 390, 7],
      [470, null, 6],
    ]);
  });

  it("computes decimal edges from whole steps, so they do not drift", () => {
    const bins = withEmptyBins(
      [
        { from: 0.08, to: 0.1, akvarium: 5 },
        { from: 0.14, to: 0.16, akvarium: 6 },
      ],
      0.02,
    );
    expect(bins.map((bin) => bin.from)).toEqual([0.08, 0.1, 0.12, 0.14]);
    expect(bins.map((bin) => bin.to)).toEqual([0.1, 0.12, 0.14, 0.16]);
  });

  it("the page draws the filled gap as a row with 0", async () => {
    api.measurementAggregate.mockResolvedValue(ready());
    render(<PilotMeasurementAggregatePage />);
    await screen.findByText("Darabszámok sávonként");
    // the fixture has 360-370, 380-390 and 440-450: 370-380 and 390-440 are filled in
    expect(screen.getByText("370–380")).toBeTruthy();
    expect(screen.getByText("430–440")).toBeTruthy();
  });
});
