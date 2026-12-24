import { faunaMarinIcpAdapter } from "./adapters/faunamarin.icp-adapter.js";
import { oceamoIcpAdapter } from "./adapters/oceamo.icp-adapter.js";
import {
  ICP_MIN_TANK_ROWS,
  ICP_PLAUSIBLE_TANK_RANGES,
  ICP_REQUIRED_TANK_ELEMENTS,
  IcpReadError,
  type IcpLabAdapter,
  type IcpParsedReport,
  type IcpReadFailure,
} from "./icp-lab-adapter.js";

export type IcpReadOutcome =
  | { ok: true; adapterKey: string; report: IcpParsedReport }
  | { ok: false; failure: IcpReadFailure; adapterKey: string | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * THE COMMON PART OF A READING: pick the adapter, parse, and check what no adapter may skip (the dates against each other and against
 * today, the minimum rows, the main elements, the plausibility). `today` is the Budapest `YYYY-MM-DD`.
 */
export function readIcpLines(
  lines: readonly string[],
  options: {
    today: string;
    adapters?: readonly IcpLabAdapter[];
  },
): IcpReadOutcome {
  const adapters = options.adapters ?? ICP_LAB_ADAPTERS;
  if (lines.filter((line) => line.trim() !== "").length < 10)
    return { ok: false, failure: "NO_TEXT_LAYER", adapterKey: null };
  const adapter = adapters.find((a) => a.matches(lines));
  if (!adapter) return { ok: false, failure: "UNKNOWN_LAB", adapterKey: null };
  try {
    const report = adapter.parse(lines);
    checkReport(
      report,
      options.today,
      adapter.requiredTankElements?.(lines) ?? ICP_REQUIRED_TANK_ELEMENTS,
    );
    return { ok: true, adapterKey: adapter.key, report };
  } catch (error) {
    if (error instanceof IcpReadError)
      return { ok: false, failure: error.code, adapterKey: adapter.key };
    throw error;
  }
}

function checkReport(
  report: IcpParsedReport,
  today: string,
  required: readonly string[],
): void {
  // sampling <= arrival <= today: a day-month swap fails here even when the day is under 12
  if (
    !DAY.test(report.sampledAt) ||
    !DAY.test(report.arrivedAt) ||
    report.sampledAt > report.arrivedAt ||
    report.arrivedAt > today
  )
    throw new IcpReadError("DATE_UNREADABLE");
  const tank = report.results.filter((r) => r.sampleKind === "TANK");
  const present = new Set(
    tank.filter((r) => r.value !== null).map((r) => r.elementCode),
  );
  if (
    tank.length < ICP_MIN_TANK_ROWS ||
    required.some((code) => !present.has(code))
  )
    throw new IcpReadError("TOO_FEW_ROWS");
  for (const r of tank) {
    const range = ICP_PLAUSIBLE_TANK_RANGES[r.elementCode];
    if (!range || r.value === null) continue;
    const v = Number(r.value);
    if (r.unit !== range.unit || v < range.min || v > range.max)
      throw new IcpReadError("PLAUSIBILITY", r.elementCode);
  }
}

/** The first adapter that recognises the report wins, so an adapter recognises only ITS laboratory. */
export const ICP_LAB_ADAPTERS: readonly IcpLabAdapter[] = [
  faunaMarinIcpAdapter,
  oceamoIcpAdapter,
];
