import type { Prisma } from "@acropora/database";
import {
  RECOMMENDATION_FAILURE_CATEGORIES,
  recommendationHeadingsIn,
  type MeasurementRecommendationStatus,
  type MeasurementRecommendationSummary,
  type RecommendationFailureCategory,
} from "@acropora/types";

import { effectOf, type JevEffectRow } from "./jev-candidate-source.js";

/*
  THE SUMMARY'S PURE PARTS (t-20261205-ajanlas-osszesito): what the service counts in the database comes in, what the admin API
  shows goes out. No text leaves: a draft becomes its length, its candidate count and the headings it carries.
*/

type LatestDraft = MeasurementRecommendationSummary["latestDrafts"][number];

/** One newest draft, without its words. */
export function latestDraftOf(row: {
  id: string;
  status: MeasurementRecommendationStatus;
  aiModel: string | null;
  aiRequestedAt: Date | null;
  candidates: Prisma.JsonValue;
  aiDraft: string | null;
}): LatestDraft {
  const draft = row.aiDraft ?? "";
  return {
    id: row.id,
    status: row.status,
    aiModel: row.aiModel,
    aiRequestedAt: row.aiRequestedAt?.toISOString() ?? null,
    candidateCount: Array.isArray(row.candidates) ? row.candidates.length : 0,
    draftLength: draft.length,
    headings: recommendationHeadingsIn(draft),
  };
}

/** Every status present, a missing one as 0. */
export function byStatusOf(
  groups: readonly { status: MeasurementRecommendationStatus; count: number }[],
): Record<MeasurementRecommendationStatus, number> {
  const counts: Record<MeasurementRecommendationStatus, number> = {
    DRAFT: 0,
    APPROVED: 0,
  };
  for (const group of groups) counts[group.status] += group.count;
  return counts;
}

/**
 * The JEV supply: each product's latest water-effect row by status, and how many give a candidate by the candidate source's own
 * rule (`effectOf`). The rows come already limited to the ACTIVE products (`latestJevEffectRows` with `activeProductsOnly`, in
 * SQL): an inactive product never becomes a candidate, so it is not counted.
 */
export function jevSupplyOf(
  rows: readonly JevEffectRow[],
): MeasurementRecommendationSummary["jevSupply"] {
  const byStatus: Record<string, number> = {};
  let usable = 0;
  for (const row of rows) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    if (effectOf(row)) usable += 1;
  }
  return { byStatus, usable };
}

/** The category a failed request wrote into its audit row, or UNKNOWN when the row carries none that this build knows. */
export function failureCategoryOf(
  metadata: Prisma.JsonValue | null | undefined,
): RecommendationFailureCategory {
  const raw =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? metadata.category
      : null;
  return (RECOMMENDATION_FAILURE_CATEGORIES as readonly unknown[]).includes(raw)
    ? (raw as RecommendationFailureCategory)
    : "UNKNOWN";
}

/**
 * THE FAILED REQUESTS (t-20261205-ajanlas-bukott-keres): the count of the last 24 hours (exact, from the database), their split by category
 * (from the newest rows read, at most the cap), and the newest failure ever with its category. Nothing but a count, a category and a time.
 */
export function failedRequestsOf(input: {
  last24hCount: number;
  last24hRows: readonly { metadata: Prisma.JsonValue | null }[];
  newest: { createdAt: Date; metadata: Prisma.JsonValue | null } | null;
}): MeasurementRecommendationSummary["failedRequests"] {
  const byCategoryLast24h: Partial<
    Record<RecommendationFailureCategory, number>
  > = {};
  for (const row of input.last24hRows) {
    const category = failureCategoryOf(row.metadata);
    byCategoryLast24h[category] = (byCategoryLast24h[category] ?? 0) + 1;
  }
  return {
    last24h: input.last24hCount,
    byCategoryLast24h,
    lastFailedAt: input.newest?.createdAt.toISOString() ?? null,
    lastFailedCategory: input.newest
      ? failureCategoryOf(input.newest.metadata)
      : null,
  };
}
