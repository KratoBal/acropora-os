import type { AssetMaintenanceKind } from "@acropora/types";

/**
 * A "KARBANTARTÁS INDÍTÁSA" LINKJE (kártya c8f4ec0c): az eszközből előtöltött új karbantartási lap. A partnert és a helyszínt a szerver oldja fel az
 * eszközből (`maintenance-start`), ezért a link csak az eszközt és, ha ismert, a fajtát viszi.
 */
export function startMaintenanceHref(
  assetId: string,
  kind?: AssetMaintenanceKind | null,
): string {
  const params = new URLSearchParams({ assetId });
  if (kind) params.set("kind", kind);
  return `/szerviz/karbantartas/uj?${params.toString()}`;
}
