/**
 * WHERE A MEASUREMENT CAME FROM, FOR THE LOG'S FILTER (task os-aquawiz-meresnaplo-szuro, acrobot 70724). The AquaWiz controller writes a KH
 * and pH row every hour (24 a day), which buries the measurements a person made; the log offers All / Manual / AquaWiz, All by default.
 * "Manual" is every row that is not the controller's: a colleague's (no source or a typed note), a ReefClub customer's, a shop's.
 * The value is the one the import writes (`apps/api/src/integrations/aquawiz/aquawiz-sync.service.ts`, `SOURCE`); a spec reads that file
 * so the two cannot drift apart.
 */
export const AQUAWIZ_MEASUREMENT_SOURCE = "AQUAWIZ";

export const MEASUREMENT_SOURCE_FILTERS = [
  { value: "all", label: "Mind" },
  { value: "manual", label: "Kézi" },
  { value: "aquawiz", label: "AquaWiz" },
] as const;
export type MeasurementSourceFilter =
  (typeof MEASUREMENT_SOURCE_FILTERS)[number]["value"];

export const isAquaWizMeasurement = (source: string | null | undefined) =>
  source === AQUAWIZ_MEASUREMENT_SOURCE;

/** Does an occasion with this `source` belong in the log under the filter? */
export function matchesMeasurementSource(
  source: string | null | undefined,
  filter: MeasurementSourceFilter,
): boolean {
  if (filter === "all") return true;
  return filter === "aquawiz"
    ? isAquaWizMeasurement(source)
    : !isAquaWizMeasurement(source);
}
