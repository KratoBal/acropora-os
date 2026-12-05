import type { Prisma } from "@acropora/database";
import {
  recommendationHeadingsIn,
  type MeasurementRecommendationStatus,
  type MeasurementRecommendationSummary,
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
 * The JEV supply over the ACTIVE products: each product's latest water-effect row by status, and how many of them give a
 * candidate by the candidate source's own rule (`effectOf`). An inactive product never becomes a candidate, so it is not counted.
 */
export function jevSupplyOf(
  rows: readonly JevEffectRow[],
  activeProductIds: ReadonlySet<string>,
): MeasurementRecommendationSummary["jevSupply"] {
  const byStatus: Record<string, number> = {};
  let usable = 0;
  for (const row of rows) {
    if (!activeProductIds.has(row.productId)) continue;
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    if (effectOf(row)) usable += 1;
  }
  return { byStatus, usable };
}
