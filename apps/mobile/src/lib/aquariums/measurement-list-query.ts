import type { MeasurementSourceFilter } from "./measurement-source";

/**
 * THE MEASUREMENT LIST'S QUERY ON THE APP (task os-meresnaplo-lapozas; the server side is #3438). The AquaWiz import writes an occasion
 * every hour, so the aquarium screen asks for a page of 20 occasions, newest first, with the source chip on the server and a cursor
 * (`before`, the previous page's `nextBefore`) for the older ones. No query is the full list, as an old build asks.
 */
export const MEASUREMENT_PAGE_SIZE = 20;

export interface MeasurementListQuery {
  source?: Exclude<MeasurementSourceFilter, "all">;
  limit?: number;
  before?: string;
}

/** The query string, "" for none; "all" is not sent (it is the server's default). */
export function measurementListSearch(
  query: MeasurementListQuery = {},
): string {
  const params: string[] = [];
  if (query.source) params.push(`source=${encodeURIComponent(query.source)}`);
  if (query.limit !== undefined) params.push(`limit=${query.limit}`);
  if (query.before) params.push(`before=${encodeURIComponent(query.before)}`);
  return params.length ? `?${params.join("&")}` : "";
}

/** The query of one page of the aquarium screen. */
export function measurementPageQuery(
  filter: MeasurementSourceFilter,
  before: string | null | undefined,
): MeasurementListQuery {
  return {
    limit: MEASUREMENT_PAGE_SIZE,
    ...(filter === "all" ? {} : { source: filter }),
    ...(before ? { before } : {}),
  };
}
