import { customerRangeFor } from "@acropora/aquarium-calc";
import type {
  AquariumAggregateBin,
  AquariumAggregateSource,
  AquariumMeasurementAggregateReady,
} from "@acropora/types";

/**
 * THE WATER-MEASUREMENT AGGREGATE VIEW'S SETTINGS (task os-vizmeres-osszesito-nezet, acrobot 68534): the parameters the view offers, and
 * what it sends to `GET /aquariums/measurement-aggregate` for each. The route needs a bin width for every parameter and a plausible range for
 * every parameter but calcium (the server has calcium's approved 100-800 mg/l; for anything else it invents nothing and answers 400).
 *
 * THE PLAUSIBLE RANGE IS A TYPO FILTER, NOT A RECOMMENDATION: a value outside it (a slip of the finger, another unit) does not count, it only
 * shows up as a count. The magnesium (800-2000 mg/l) and KH (2-20 dKH) ranges are the ones the episodes' fact sheets use (kalcium-epizod
 * tenyek.md, checked by barracuda); nitrate (0-100 mg/l) and phosphate (0-5 mg/l) are this view's proposal, the hobby's usual measured span.
 * The bin widths put each approved band's ends on column edges (380 and 450 on 10, 1250 and 1350 on 25, 7 and 9 on 0.5, 10 on 2).
 */
export interface AggregateParameterSetting {
  code: "KALCIUM" | "MAGNEZIUM" | "KH" | "NITRAT" | "FOSZFAT";
  label: string;
  binWidth: number;
  /** `null`: the server's default (calcium only). */
  plausible: { min: number; max: number } | null;
}

/** The view opens on calcium: the only parameter with the route's own plausible range. */
export const DEFAULT_AGGREGATE_PARAMETER: AggregateParameterSetting = {
  code: "KALCIUM",
  label: "Kalcium",
  binWidth: 10,
  plausible: null,
};

export const AGGREGATE_PARAMETERS: readonly AggregateParameterSetting[] = [
  DEFAULT_AGGREGATE_PARAMETER,
  {
    code: "MAGNEZIUM",
    label: "Magnézium",
    binWidth: 25,
    plausible: { min: 800, max: 2000 },
  },
  { code: "KH", label: "KH", binWidth: 0.5, plausible: { min: 2, max: 20 } },
  {
    code: "NITRAT",
    label: "Nitrát",
    binWidth: 2,
    plausible: { min: 0, max: 100 },
  },
  {
    code: "FOSZFAT",
    label: "Foszfát",
    binWidth: 0.02,
    plausible: { min: 0, max: 5 },
  },
];

export const AGGREGATE_SOURCE_OPTIONS: readonly {
  value: AquariumAggregateSource;
  label: string;
}[] = [
  { value: "SHOP", label: "Munkatárs mérte" },
  { value: "MANUAL", label: "Vevő mérte (ReefClub)" },
  { value: "ALL", label: "Mind" },
];

export function aggregateSetting(code: string): AggregateParameterSetting {
  return (
    AGGREGATE_PARAMETERS.find((setting) => setting.code === code) ??
    DEFAULT_AGGREGATE_PARAMETER
  );
}

/** The request's query: the parameter, the source, sea water, the bin width, and the plausible range where the server has none. */
export function aggregateQuery(
  setting: AggregateParameterSetting,
  source: AquariumAggregateSource,
): URLSearchParams {
  const query = new URLSearchParams({
    parameter: setting.code,
    source,
    waterType: "TENGERI",
    binWidth: String(setting.binWidth),
  });
  if (setting.plausible) {
    query.set("min", String(setting.plausible.min));
    query.set("max", String(setting.plausible.max));
  }
  return query;
}

/**
 * THE TARGET BAND IS SHOWN ONLY WHEN IT IS AN APPROVED CUSTOMER BAND, AND THE SAME ONE (acrobot 68534: no target band for phosphate). The
 * route compares with the OS's internal target list, which has a phosphate entry too (0-0.1, the Figma sample's number); the approval
 * register (`customerRangeFor`, `@acropora/aquarium-calc`) does not open phosphate (Balázs 2026-11-11, "foszfát NEM", and a second, named
 * lock). So the view asks the register, not a list of its own: a band that is not approved, or that differs from the approved one, shows
 * nothing at all (no line, no shares), whatever the answer carries.
 *
 * WHEN PHOSPHATE IS OPENED IN THE REGISTER, MOVE THE ROUTE'S BAND WITH IT (barracuda 68544): the route compares with
 * `AQUARIUM_MEASUREMENT_TARGET_RANGE.FOSZFAT` (0-0.1), not with the register. If the register opens phosphate with another band (Balázs
 * named 0.03-0.15 for the videos on 2026-12-07; the register stays closed), the two differ and this view still shows nothing: safe, but
 * surprising. Opening it means setting both to the same band.
 */
export function shownTarget(
  result: AquariumMeasurementAggregateReady,
): NonNullable<AquariumMeasurementAggregateReady["target"]> | null {
  if (!result.target) return null;
  const approved = customerRangeFor(result.parameter, result.waterType);
  if (!approved) return null;
  if (approved.min !== result.target.min || approved.max !== result.target.max)
    return null;
  return result.target;
}

/**
 * THE GAPS BETWEEN THE BINS, AS ZERO COLUMNS (barracuda 68544): the route leaves an empty bin out, and a chart that draws only the bins
 * that came would put two distant peaks side by side and give the distribution a false shape. Between the lowest and the highest closed
 * bin every missing step is added with 0 aquariums; the open ends (`from` or `to` null) stay where they are, and a masked "<5" cell is
 * left as it is. The edges are computed from whole steps of the bin width, so 0.1 + 0.02 does not drift.
 */
export function withEmptyBins(
  bins: readonly AquariumAggregateBin[],
  binWidth: number,
): AquariumAggregateBin[] {
  const closed = bins.filter((bin) => bin.from !== null && bin.to !== null);
  if (closed.length === 0) return [...bins];
  const step = (value: number) => Math.round(value / binWidth);
  const edge = (k: number) => Number((k * binWidth).toPrecision(12));
  const byStep = new Map(closed.map((bin) => [step(bin.from as number), bin]));
  const first = Math.min(...byStep.keys());
  const last = Math.max(...byStep.keys());
  const filled: AquariumAggregateBin[] = [];
  for (let k = first; k <= last; k++)
    filled.push(
      byStep.get(k) ?? { from: edge(k), to: edge(k + 1), akvarium: 0 },
    );
  return [
    ...bins.filter((bin) => bin.from === null),
    ...filled,
    ...bins.filter((bin) => bin.to === null),
  ];
}
