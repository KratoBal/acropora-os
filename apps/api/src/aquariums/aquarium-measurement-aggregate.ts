import {
  AQUARIUM_AGGREGATE_MIN_AQUARIUMS,
  AQUARIUM_AGGREGATE_MIN_CELL,
  type AquariumAggregateBin,
  type AquariumAggregateCount,
  type AquariumMeasurementAggregateReady,
  type AquariumMeasurementAggregateUnavailable,
} from "@acropora/types";

/**
 * AZ ÖSSZESÍTÉS SZÁMÍTÁSA, TISZTA FÜGGVÉNY (task os-vizmeres-osszesites). A bemenet egy akváriumonkénti legutóbbi érték (a lekérdezés
 * adja, azonosító NÉLKÜL), a kimenet csak összesített szám: percentilisek, a célsávhoz viszonyított arányok, sávos eloszlás. Itt dől el
 * minden, ami a kis számok védelme: 30 alatt semmi, 5 alatti cella "<5".
 */

export interface AggregateInput {
  /** Egy akvárium = egy érték (a legutóbbi); `manual`: a vevő saját appjából jött. */
  values: readonly { value: number; manual: boolean }[];
  plausible: { min: number; max: number };
  target: { min: number; max: number } | null;
  binWidth: number;
  /** Ez alatti érték egy nyitott alsó sávba megy. */
  tailBelow?: number;
  /** Ez és ennél nagyobb érték egy nyitott felső sávba megy. */
  tailAbove?: number;
}

export type AggregateResult =
  | AquariumMeasurementAggregateUnavailable
  | Pick<
      AquariumMeasurementAggregateReady,
      | "available"
      | "sources"
      | "plausibleRange"
      | "akvarium"
      | "kiszurtHihetoTartomanyonKivul"
      | "percentiles"
      | "target"
      | "binWidth"
      | "bins"
    >;

/** Egy cella: 1-4 "<5", 5 és több szám. A nulla szám (nincs mit elrejteni). */
export function maskCell(count: number): AquariumAggregateCount {
  return count > 0 && count < AQUARIUM_AGGREGATE_MIN_CELL ? "<5" : count;
}

/** Hány tizedesjegye van a számnak (a sáv-szélességből a kerekítés pontossága). */
export function decimalsOf(value: number): number {
  const text = String(value);
  if (/e/i.test(text)) return 6;
  return text.split(".")[1]?.length ?? 0;
}

const round = (value: number, digits: number) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/** A `percentile_cont` szabálya: lineáris átlag a két szomszédos rendezett érték között. */
export function percentile(sorted: readonly number[], p: number): number {
  const position = p * (sorted.length - 1);
  const low = Math.floor(position);
  const high = Math.ceil(position);
  const lower = sorted[low]!;
  const upper = sorted[high]!;
  return lower + (upper - lower) * (position - low);
}

const onEdge = (value: number, width: number) => {
  const ratio = value / width;
  return Math.abs(ratio - Math.round(ratio)) < 1e-9;
};

export function aggregateMeasurements(input: AggregateInput): AggregateResult {
  const valid = input.values.filter(
    (v) => v.value >= input.plausible.min && v.value <= input.plausible.max,
  );
  if (valid.length < AQUARIUM_AGGREGATE_MIN_AQUARIUMS)
    return {
      available: false,
      reason: "too_few_aquariums",
      minimumAquariums: AQUARIUM_AGGREGATE_MIN_AQUARIUMS,
    };
  const digits = decimalsOf(input.binWidth);
  const sorted = valid.map((v) => v.value).sort((a, b) => a - b);
  const manual = valid.filter((v) => v.manual).length;

  const share = (count: number) => Math.round((100 * count) / valid.length);
  const target = input.target
    ? {
        min: input.target.min,
        max: input.target.max,
        belowPercent: share(sorted.filter((v) => v < input.target!.min).length),
        inPercent: share(
          sorted.filter((v) => v >= input.target!.min && v <= input.target!.max)
            .length,
        ),
        abovePercent: share(sorted.filter((v) => v > input.target!.max).length),
        onBinEdges:
          onEdge(input.target.min, input.binWidth) &&
          onEdge(input.target.max, input.binWidth),
      }
    : null;

  // the bins: by the index of the multiple of the width, the open tails apart
  const counts = new Map<
    string,
    { bin: Omit<AquariumAggregateBin, "akvarium">; n: number }
  >();
  const add = (key: string, bin: Omit<AquariumAggregateBin, "akvarium">) => {
    const entry = counts.get(key) ?? { bin, n: 0 };
    entry.n += 1;
    counts.set(key, entry);
  };
  for (const value of sorted) {
    if (input.tailBelow !== undefined && value < input.tailBelow)
      add("below", { from: null, to: input.tailBelow });
    else if (input.tailAbove !== undefined && value >= input.tailAbove)
      add("above", { from: input.tailAbove, to: null });
    else {
      const index = Math.floor(value / input.binWidth + 1e-9);
      add(`bin${index}`, {
        from: round(index * input.binWidth, digits),
        to: round((index + 1) * input.binWidth, digits),
      });
    }
  }
  const order = (bin: Omit<AquariumAggregateBin, "akvarium">) =>
    bin.from === null ? -Infinity : bin.to === null ? Infinity : bin.from;
  const bins = [...counts.values()]
    .sort((a, b) => order(a.bin) - order(b.bin))
    .map(({ bin, n }) => ({ ...bin, akvarium: maskCell(n) }));

  return {
    available: true,
    sources: {
      SHOP: maskCell(valid.length - manual),
      MANUAL: maskCell(manual),
    },
    plausibleRange: input.plausible,
    akvarium: valid.length,
    kiszurtHihetoTartomanyonKivul: maskCell(input.values.length - valid.length),
    percentiles: {
      p10: round(percentile(sorted, 0.1), digits),
      p25: round(percentile(sorted, 0.25), digits),
      p50: round(percentile(sorted, 0.5), digits),
      p75: round(percentile(sorted, 0.75), digits),
      p90: round(percentile(sorted, 0.9), digits),
    },
    target,
    binWidth: input.binWidth,
    bins,
  };
}
