/**
 * WHERE A MEASUREMENT CAME FROM, FOR THE AQUARIUM SCREEN'S FILTER (task os-aquawiz-meresnaplo-szuro, acrobot 70724). The AquaWiz controller
 * writes a KH and pH row every hour, which buries the measurements a person made; the screen offers All / Manual / AquaWiz, All first.
 * The web's rule is the same (`@acropora/types` measurement-source.ts; the app does not use that package): "Manual" is every row that is
 * not the controller's. The value is the one the import writes (`apps/api/src/integrations/aquawiz/aquawiz-sync.service.ts`, `SOURCE`);
 * the spec reads that file, so the two cannot drift apart.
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

export function matchesMeasurementSource(
  source: string | null | undefined,
  filter: MeasurementSourceFilter,
): boolean {
  if (filter === "all") return true;
  return filter === "aquawiz"
    ? isAquaWizMeasurement(source)
    : !isAquaWizMeasurement(source);
}
